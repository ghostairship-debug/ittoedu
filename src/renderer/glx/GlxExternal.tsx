import { DismissibleError } from '../ui/DismissibleError'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { RefreshCw, Undo2, X } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { GlxDocumentScope } from '../../shared/workbench/glxDesktop'
import type {
  GlxExternalCommand as Command, GlxExternalResult as Result, GlxExternalSession as Session,
} from '../../shared/workbench/glxExternal'
import { GlxExternalReview } from './GlxExternalReview'
import { ExternalSession, NewExternal } from './GlxExternalSource'
import './GlxExternal.css'

interface Props {
  scope: GlxDocumentScope; project: ProjectData; path: string; hasDraft?: boolean
  onClose(): void; onReceive(snapshot: DocumentSnapshot): void; onUndo(): Promise<void>
  track<T>(task: Promise<T>): Promise<T>
}

function SessionList({ sessions, selected, choose }: {
  sessions: Session[]; selected?: string; choose(id: string): void
}) {
  const [filter, setFilter] = useState('')
  const query = filter.trim().toLocaleLowerCase()
  const filtered = sessions.filter(s => !query || [s.sourcePath, s.bundleEntry, s.origin, s.message, s.material ? '跨稿副本' : undefined]
    .some(v => v?.toLocaleLowerCase().includes(query)))
  const pending = sessions.reduce((count, item) => count + item.pending, 0)
  return <>
    <h4>来源与取出记录{pending > 0 && ' · ' + pending + ' 项待处理'}</h4>
    {sessions.length === 0 ? <p>取出或关联后，在这里继续核对。</p> : <>
      <input type="search" aria-label="搜索来源与取出记录" placeholder="搜索来源或文件名"
        value={filter} onChange={e => setFilter(e.target.value)} />
      {!filtered.length && <p>没有匹配的来源。</p>}
      {filtered.map(s => <button key={s.sessionId} aria-pressed={s.sessionId === selected} onClick={() => choose(s.sessionId)}>
        <span>{s.material ? '跨稿副本' : s.bundleEntry ? s.bundleEntry + ' 与依赖' : s.sourcePath || '完整工程'}</span>
        <small>{s.material ? '手动审阅' : s.linked ? s.paused ? '已暂停' : '跟随保存' : '副本'}{s.revision !== undefined && ' · 修订 ' + s.revision}
          {s.pending > 0 && ' · ' + s.pending + ' 项待处理'}</small>
        <small title={s.origin}>{s.origin}</small>
      </button>)}
    </>}
  </>
}

export function GlxExternal({ scope, project, path, hasDraft, onClose, onReceive, track, onUndo }: Props) {
  const [sessions, setSessions] = useState<Session[]>([])
  const [upstreams, setUpstreams] = useState<Result['upstreams']>()
  const [selected, select] = useState<string>()
  const [link, setLink] = useState(false)
  const [review, compare] = useState<Result['review']>()
  const [undoRevision, allowUndo] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const pending = useRef(false)
  const panel = useRef<HTMLElement>(null)
  const session = sessions.find(s => s.sessionId === selected)
  const files = Object.keys(project.files)
  function choose(id?: string, linking = false) {
    select(id); setLink(linking); setMessage(''); setError('')
  }
  async function run(task: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setBusy(true); setError(''); setMessage('')
    try { await task() }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { pending.current = false; setBusy(false) }
  }
  function send(command: Command) {
    void run(async () => {
      const result = await track(window.desktopAPI!.glx!({ type: 'external', ...scope, command }))
      if (result.cancelled) return
      const { snapshot } = result
      if (snapshot) {
        onReceive(snapshot)
        if (snapshot.revision !== scope.baseRevision && snapshot.undoDepth) allowUndo(snapshot.revision)
      }
      setSessions(result.sessions)
      if (result.upstreams) setUpstreams(result.upstreams)
      const created = result.sessions.find(entry => !sessions.some(old => old.sessionId === entry.sessionId))
      const active = result.review?.sessionId ?? (command.action !== 'inspect' && created ? created.sessionId : selected)
      select(result.sessions.some(entry => entry.sessionId === active) ? active : undefined)
      // A partial acceptance can return a second review for the held files.
      // Show the receipt and its undo before continuing with those entries.
      compare(command.action === 'apply' ? undefined : result.review)
      setMessage([result.message, result.path].filter(Boolean).join(' · ') ||
        (command.action === 'apply' ? '已按选择处理。' : ''))
    })
  }
  useEffect(() => { send({ action: 'inspect' }) }, [])
  useEffect(() => {
    if (!busy && document.activeElement === document.body) panel.current?.focus({ preventScroll: true })
  }, [busy, review])
  const unpin = async (target: NonNullable<Result['review']>) => {
    if (!target.pin) return
    const result = await track(window.desktopAPI!.glx!({
      type: 'external', ...scope, command: { action: 'unpin', sessionId: target.sessionId, reviewId: target.reviewId },
    }))
    if (!result.cancelled) setSessions(result.sessions)
  }
  const close = () => {
    if (!review?.pin) { onClose(); return }
    void run(async () => {
      try { await unpin(review) } catch { /* Closing must succeed even if clearing the pin preview fails. */ }
      onClose()
    })
  }
  const reference = (action: () => Promise<void>) => void run(async () => {
    await action()
    if (review?.pin) {
      try { await unpin(review) } catch { /* Best-effort cleanup before closing. */ }
    }
    onClose()
  })
  const back = () => {
    if (!review?.pin) { compare(undefined); setError(''); setMessage(''); return }
    void run(async () => {
      try { await unpin(review) } catch { /* Still leave the review and clear stale state. */ }
      compare(undefined); setError(''); setMessage('')
    })
  }
  function keyboard(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape' && !e.nativeEvent.isComposing && !busy) return review ? back() : close()
    if (e.key !== 'Tab') return
    const controls = e.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, summary')
    const first = controls[0], last = controls[controls.length - 1]
    if (e.target === e.currentTarget || e.target === (e.shiftKey ? first : last)) {
      e.preventDefault(); (e.shiftKey ? last : first)?.focus()
    }
  }
  return createPortal(<div className="modal-backdrop">
    <section className="modal glx-external" role="dialog" aria-modal="true" aria-label="来源与外改" aria-busy={busy}
      ref={panel} tabIndex={-1} onKeyDown={keyboard}>
      <header>
        <h2 className="modal__title">{review?.pin ? '固定到所选版本' : review ? session?.material ? '审阅跨稿更新' : '核对外改' : '来源与外改'}</h2>
        <small className="glx-external-grow">{hasDraft ? '草稿仍在编辑器中。这里只核对已应用的内容。' : project.manifest.title}</small>
        {!review && <button disabled={busy} onClick={() => send({ action: 'inspect' })}><RefreshCw size={14} />刷新记录</button>}
        <button autoFocus disabled={busy} onClick={close} aria-label="关闭来源与外改"><X size={16} /></button>
      </header>
      {review ? <GlxExternalReview key={review.reviewId} review={review} busy={busy} error={error} message={message}
        material={session?.material}
        stale={review.revision !== scope.baseRevision} onReference={reference} onBack={back}
        onRecover={() => send(review.pin ? { action: 'pin', sessionId: review.sessionId, versionId: review.versionId }
          : { action: 'recover', sessionId: review.sessionId })}
        onApply={decisions => send({ action: 'apply', reviewId: review.reviewId, decisions })} /> : <>
        <div className="glx-external-body" inert={busy}>
          <aside aria-label="来源记录">
            <button aria-pressed={!session && !link} onClick={() => choose()}>取出与合回</button>
            <button aria-pressed={!session && link} onClick={() => choose(undefined, true)}>关联来源</button>
            <SessionList sessions={sessions} selected={selected} choose={choose} />
          </aside>
          {session ? <ExternalSession key={session.sessionId} session={session} send={send} onReference={reference} />
            : <NewExternal key={String(link)} link={link} send={send} files={files} path={path}
              streaming={project.manifest.media?.includes(path)} media={project.manifest.media} destinations={upstreams ?? []} />}
        </div>
        <footer>
          {error ? <DismissibleError className="glx-external-grow" message={error} onDismiss={() => setError('')} />
            : <div className="glx-external-grow" role="status">{busy ? '正在处理…' : message ||
              '工程保存后，取出基稿、待处理回件和跟随关系保存在本机，重开原工程可继续核对。'}</div>}
          {undoRevision === scope.baseRevision && <button disabled={busy} onClick={() => void run(async () => {
            await onUndo(); allowUndo(undefined); setMessage('已撤销本次工程修改。')
          })}><Undo2 size={15}/>撤销本次合回</button>}
          <button disabled={busy} onClick={onClose}>完成</button>
        </footer>
      </>}
    </section>
  </div>, document.body)
}
