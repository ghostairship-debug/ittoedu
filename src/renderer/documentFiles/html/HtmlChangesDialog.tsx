import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DocumentHostAPI } from '../../../shared/workbench/desktop'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlSourceAddress } from '../../../shared/html/sourceEditCommands'
import type { LiveTarget } from '../../../shared/html/liveTarget'
import { DismissibleError } from '../../ui/DismissibleError'
import { clearHtmlSavedChange, htmlOriginalChanges, htmlRecoveryTargets, htmlSavedChanges, restoreHtmlOriginal,
  type HtmlOriginalChange, type HtmlRecoveryAddress, type HtmlSavedChange } from './htmlOriginalChanges'
import './htmlChangesDialog.css'

type Props = {
  api: DocumentHostAPI
  snapshot: DocumentSnapshot
  path?: string
  source: string
  liveTarget?: LiveTarget
  disabled?: boolean
  onLocate?(address: HtmlSourceAddress): void
  onRestore(source: string): Promise<unknown>
  onClose(): void
}

function RecoveryDestination({ source, row, liveTarget, disabled, adopt }: {
  source: string; row: HtmlSavedChange; liveTarget?: LiveTarget; disabled: boolean; adopt(address: HtmlRecoveryAddress): void
}) {
  const [query, search] = useState('')
  const [selected, select] = useState('')
  const targets = useMemo(() => htmlRecoveryTargets(source, liveTarget, row.text), [source, liveTarget, row.text])
  const matches = targets.filter(item => (item.label + ' ' + item.value).toLowerCase().includes(query.trim().toLowerCase()))
  const target = matches.find(item => item.key === selected)
  return <div className="html-changes__destination">
    <input type="search" aria-label="查找新位置" placeholder="输入正文或元素名称查找新位置" value={query}
      onChange={e => { search(e.target.value); select('') }} />
    <select aria-label="新的正文位置" value={selected} onChange={e => select(e.target.value)}>
      <option value="">{!matches.length ? '未找到可选正文' : matches.length > 80 ? '显示前 80 处，可继续查找' : '选择新的正文位置'}</option>
      {matches.slice(0, 80).map(item => <option key={item.key} value={item.key}>
        {item.value.trim().slice(0, 60)} · {item.label}
      </option>)}
    </select>
    {target && <>
      <div><span>将替换</span>{target.value}</div>
      <div><span>改为</span>{row.text || '（空文字）'}</div>
      <button type="button" disabled={disabled} onClick={() => adopt(target.address)}>写入新位置并移除原记录</button>
    </>}
  </div>
}

export function HtmlChangesDialog({ api, snapshot, path, source, liveTarget, disabled, onLocate, onRestore, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const [query, search] = useState('')
  const [rows, show] = useState<HtmlOriginalChange[]>()
  const [saved, setSaved] = useState<HtmlSavedChange[]>([])
  const [moving, setMoving] = useState<HtmlSavedChange>()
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
    setSaved([])
    setMoving(undefined)
    report('')
    let active = true
    async function read() {
      let retained: HtmlSavedChange[] = []
      try {
        retained = htmlSavedChanges(source)
        setSaved(retained)
      } catch (reason) { report(reason instanceof Error ? reason.message : '读取保留的修改失败。') }
      if (snapshot.undoDepth === 0) return show([])
      const before = await api.readOriginalHtml?.(documentId, epoch, revision, path)
      if (!active) return
      if (before === undefined) return retained.length ? show([]) : report('当前撤销记录中没有可对照的网页原文。')
      show(htmlOriginalChanges(before, source))
    }
    void read().catch(reason => { if (active) report(reason instanceof Error ? reason.message : '读取原文失败。') })
    return () => { active = false }
  }, [api, documentId, epoch, revision, path, source, snapshot.undoDepth])

  async function restore(row: HtmlOriginalChange | HtmlSavedChange, destination?: HtmlRecoveryAddress) {
    setBusy(true)
    report('')
    try { await onRestore('command' in row ? restoreHtmlOriginal(source, row) : clearHtmlSavedChange(source, row, destination)) }
    catch (reason) { report(reason instanceof Error ? reason.message : '恢复失败，请核对当前稿。') }
    finally { setBusy(false) }
  }

  const matches = (row: HtmlOriginalChange | HtmlSavedChange) =>
    [row.label, row.before, row.after, 'field' in row ? row.field : row.kind].some(value => value.toLowerCase().includes(query.trim().toLowerCase()))
  const result = rows?.filter(matches), retained = saved.filter(matches)
  return <dialog ref={ref} className="html-changes" aria-label="本次修改" onKeyDown={event => event.stopPropagation()} onCancel={onClose}>
    <header><strong>本次修改{path && ' · ' + path}</strong><button type="button" onClick={onClose}>关闭</button></header>
    {saved.length > 0 && <p>网页中保留了 {saved.length} 条修改记录。移除后，显示内容由网页原文和程序决定。</p>}
    {snapshot.undoDepth !== 0 && <p>正文和行内位置与撤销记录中的最早版本对照。关闭文档后不保留这份对照。</p>}
    <input type="search" aria-label="查找本次修改" placeholder="查找原文、现文或元素" value={query}
      onChange={event => search(event.target.value)} />
    <DismissibleError message={error} />
    {!error && !result && <p role="status">正在读取原文…</p>}
    {!error && result && !result.length && !retained.length && <p role="status">{rows?.length || saved.length ? '没有匹配的修改。' : '当前没有可单独恢复的文字或位置。'}</p>}
    {retained.map(row => <section key={row.kind + row.id}>
      <small>{row.label} · {row.kind}</small>
      <button type="button" disabled={busy || disabled} onClick={() => void restore(row)}>
        {row.style ? '恢复 ' + row.style.field : row.kind === '仅此处' ? '移除覆盖' : '移除旧手改'}
      </button>
      <div><span>原来</span>{row.before || '（空文字）'}</div>
      {row.text !== undefined && <button type="button" aria-expanded={moving === row} disabled={busy || disabled}
        onClick={() => setMoving(moving === row ? undefined : row)}>重新指定</button>}
      <div><span>手改</span>{row.after || '（空文字）'}</div>
      {moving === row && <RecoveryDestination source={source} row={row} liveTarget={liveTarget} disabled={busy || !!disabled}
        adopt={address => void restore(row, address)} />}
    </section>)}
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
