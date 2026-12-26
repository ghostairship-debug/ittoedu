import { DismissibleError } from '../ui/DismissibleError'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { distinguishFileFolders } from '../lessonWorkspace/view/workspaceFileLabels'
import type { ChangeReviewEntry, ChangeReviewPage, ChangeRollbackResult } from '../../shared/workbench/executionReview'

export interface ExecutionChangeReviewProps {
  runId: string
  loadPage(input: { runId: string; offset: number; limit: number }): Promise<ChangeReviewPage>
  rollback(input: { runId: string; entryId: string }): Promise<ChangeRollbackResult>
  onLocateDocument?(documentId: string): void
}

const statusLabel: Record<ChangeReviewEntry['status'], string> = {
  applied: '已应用', unchanged: '未改动', partial: '部分完成', reported: '已返回', failed: '执行失败', unknown: '结果未知',
}
const availabilityLabel: Record<ChangeReviewEntry['availability'], string> = {
  ready: '可安全回退', conflict: '当前内容已改变', 'no-before-snapshot': '缺少修改前稿',
  unverified: '缺少提交证据', external: '需在外部核对', unsupported: '不可自动回退',
}
const PAGE_SIZE = 50
const textStyle = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 } as const

function SubmittedText({ preview }: { preview: NonNullable<ChangeReviewEntry['preview']> }) {
  const before = Array.from(preview.before), after = Array.from(preview.after)
  let at = 0
  while (at < before.length && before[at] === after[at]) at++
  const excerpt = (text: string[]) => {
    const left = text.slice(Math.max(0, at - 22), at).join('').split(/\r?\n/).at(-1)
    const right = text.slice(at, at + 32).join('').replace(/^[\r\n]+/, '↵').split(/\r?\n/)[0]
    return (left || '') + (right || '') || '（空）'
  }
  return <>
    {preview.line && <div style={{ overflowWrap: 'anywhere' }}>
      第 {preview.line} 行　<del>{excerpt(before)}</del> → <strong>{excerpt(after)}</strong>
    </div>}
    <details><summary>查看修改前后正文</summary>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
        <div><strong>修改前</strong><pre style={textStyle}>{preview.before || '（空）'}</pre></div>
        <div><strong>AI 提交时</strong><pre style={textStyle}>{preview.after || '（空）'}</pre></div>
      </div>
      {preview.truncated && <p>仅显示第一处差异附近的片段。</p>}
    </details>
  </>
}

/** Per-file receipt review. A button always submits one new rollback request; no bulk/workspace-wide undo exists. */
export function ExecutionChangeReview({ runId, loadPage, rollback, onLocateDocument }: ExecutionChangeReviewProps) {
  const [offset, setOffset] = useState(0)
  const [reload, setReload] = useState(0)
  const [page, setPage] = useState<ChangeReviewPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [busyEntry, setBusyEntry] = useState<string | null>(null)
  const [results, setResults] = useState<Record<string, ChangeRollbackResult>>({})
  const panel = useRef<HTMLElement>(null)
  const reveal = useRef(false)
  useLayoutEffect(() => {
    if (!reveal.current || !page && !error) return
    reveal.current = false
    // Use the transcript's existing scroll container and reading position.
    panel.current?.parentElement?.scrollIntoView?.({ block: 'start' })
  }, [page, error])

  useEffect(() => {
    let active = true
    reveal.current = true
    setLoading(true); setError(''); setPage(null)
    void loadPage({ runId, offset, limit: PAGE_SIZE }).then(value => { if (active) setPage(value) })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : '变更审阅暂不可读取') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [runId, offset, loadPage, reload])

  const revert = async (entry: ChangeReviewEntry) => {
    if (busyEntry || entry.availability !== 'ready') return
    setBusyEntry(entry.entryId)
    try {
      const result = await rollback({ runId, entryId: entry.entryId })
      setResults(previous => ({ ...previous, [entry.entryId]: result }))
      try {
        setPage(await loadPage({ runId, offset, limit: PAGE_SIZE }))
      } catch {
        setError('变更列表未能刷新，请重新读取。')
      }
    } catch (reason) {
      setResults(previous => ({ ...previous, [entry.entryId]: { entryId: entry.entryId, status: 'unknown',
        message: reason instanceof Error ? reason.message : '回退结果未知，请重新核对文件' } }))
    } finally { setBusyEntry(null) }
  }

  const byId = new Map(page?.entries.map(entry => [entry.entryId, entry]) ?? [])
  const files = (page?.files ?? []).map(file => ({ ...file, name: file.path.split(/[\\/]/).at(-1) || file.path }))
  const folders = distinguishFileFolders(files, '工作空间根目录')
  return <section ref={panel} className="execution-change-review" aria-label="本次变更审阅">
    {loading && <p role="status">正在读取变更记录…</p>}
    <DismissibleError message={error} />
    {error && <button type="button" onClick={() => setReload(value => value + 1)}>重新读取变更记录</button>}
    {page && <>
      {page.total > 0 && <small>共 {page.total} 项{page.total > PAGE_SIZE && `，显示第 ${offset + 1}–${offset + page.entries.length} 项`} · 回退前会核对当前版本</small>}
      {files.map((file, index) => <section key={file.path} aria-label={`文件变更：${file.path}`}>
        {file.entryIds.map(id => {
          const entry = byId.get(id)
          if (!entry) return null
          const outcome = results[id]
          const reverted = outcome?.status === 'reverted'
          return <article key={id} className="execution-timeline__card" data-review-entry={id}>
            <header style={{ overflowWrap: 'anywhere' }}><strong title={file.path}>{folders[index] && folders[index] + ' / '}{file.name}</strong>
              {' · '}{reverted ? '已回退' : `${statusLabel[entry.status]} · ${availabilityLabel[entry.availability]}`}</header>
            {entry.reason && !reverted && entry.reason !== outcome?.message && <p>{entry.reason}</p>}
            {entry.documentId && onLocateDocument && <button type="button" onClick={() => onLocateDocument(entry.documentId!)}>定位文档</button>}
            {entry.preview && (entry.status === 'failed' && entry.availability === 'conflict' ? <details open>
              <summary>对照冲突内容</summary>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
                <div><h5>保留的手改</h5><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{entry.preview.before}</pre></div>
                <div><h5>AI 提议</h5><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{entry.preview.after}</pre></div>
              </div>
              {entry.preview.truncated && <p>仅显示第一处差异附近的片段。</p>}
            </details> : <SubmittedText preview={entry.preview} />)}
            {entry.previewUnavailable && <p>原提交的差异片段不可用，可展开核对版本与回执。</p>}
            <details style={{ overflowWrap: 'anywhere' }}><summary>版本与回执</summary>
              <p>{entry.name} · {file.path}</p>
              {entry.beforeVersion && <p>修改前版本：{entry.beforeVersion}</p>}
              {entry.afterVersion && <p>提交后版本：{entry.afterVersion}</p>}
            </details>
            {entry.availability === 'ready' && !reverted && <button type="button" disabled={busyEntry !== null}
              onClick={() => void revert(entry)}>{busyEntry === id ? '正在核对并回退…' : '回退此项'}</button>}
            {outcome && <p role="status">{outcome.message}</p>}
          </article>
        })}
      </section>)}
      {!page.entries.length && <p>没有已返回的可审阅变更。</p>}
      {page.total > PAGE_SIZE && <nav aria-label="变更分页">
        <button type="button" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>上一页</button>
        <button type="button" disabled={page.nextOffset === undefined || loading} onClick={() => setOffset(page.nextOffset!)}>下一页</button>
      </nav>}
    </>}
  </section>
}
