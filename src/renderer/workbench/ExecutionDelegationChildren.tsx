import { DismissibleError } from '../ui/DismissibleError'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ExecutionDesktopAPI } from '../../shared/workbench/executionDesktop'
import type { ExecutionDelegationChildDetail, ExecutionDelegationChildIdentity, ExecutionDelegationChildView } from '../../shared/workbench/delegation'
import { foldExecutionEvents, type ExecutionEvent, type ExecutionItem, type ExecutionProjection } from '../../shared/workbench/executionEvents'
import { ExecutionTimeline } from './ExecutionTimeline'
import { readableExecutionData } from './executionTimelineModel'
import { dispatchRevealInExplorer } from './revealInExplorer'
import './executionDelegationChildren.css'

const statusLabel = (status: string) => ({ pending: '准备中', preparing: '准备中', queued: '等待中', running: '进行中', stopping: '正在停止',
  stopped: '已停止', cancelled: '已停止', ready: '候选已就绪', completed: '本轮已结束', partial: '部分完成',
  failed: '失败', interrupted: '已中断', unknown: '结果待确认', unconfigured: '尚未配置' } as Record<string, string>)[status] ?? status
const childStatus = (view: ExecutionDelegationChildView) => view.executionKind === 'readonly' && view.status === 'ready'
  ? '报告已就绪' : statusLabel(view.status)
type ChildSubmission = { action: 'message' | 'resume'; text: string; id: string }
export interface ExecutionDelegationInteraction {
  drafts: Record<string, string>
  busyChildren: ReadonlySet<string>
  pendingSubmissions: Map<string, ChildSubmission>
  selected: Record<string, string | undefined>
  views: Record<string, ExecutionDelegationViewResponse | undefined>
}
type ExecutionDelegationViewResponse = { view: ExecutionDelegationChildView; projected?: ExecutionDelegationChildView; resumed?: boolean }
export const createExecutionDelegationInteraction = (): ExecutionDelegationInteraction => ({
  drafts: {}, busyChildren: new Set(), pendingSubmissions: new Map(), selected: {}, views: {},
})

export interface ExecutionDelegationTimeline {
  api: ExecutionDesktopAPI
  workspaceId: string
  ownerConversationId: string
  interaction: ExecutionDelegationInteraction
  onInteraction(update: (value: ExecutionDelegationInteraction) => ExecutionDelegationInteraction): void
}

interface ChildDetailProps {
  api: ExecutionDesktopAPI
  identity: ExecutionDelegationChildIdentity
  delegation: ExecutionDelegationTimeline
  view?: ExecutionDelegationChildView
  pendingSubmissions: Map<string, ChildSubmission>
  draft: string
  busy: boolean
  onDraft(text: string): void
  onAcceptedDraft(text: string): void
  onBusy(busy: boolean): void
  onView(view: ExecutionDelegationChildView, resumed?: boolean): void
  onClose(): void
}

function ChildDetail({ api, identity, delegation, view, pendingSubmissions, draft, busy, onDraft, onAcceptedDraft, onBusy, onView, onClose }: ChildDetailProps) {
  const [detail, setDetail] = useState<ExecutionDelegationChildDetail | null>(null)
  const [loading, setLoading] = useState(true), [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [artifact, setArtifact] = useState<{ name: string; byteLength: number; text: string | null } | null>(null)
  const [artifactBusy, setArtifactBusy] = useState(false)
  const refreshRef = useRef<() => void>(() => {})
  const onViewRef = useRef(onView); onViewRef.current = onView
  const latestChild = useRef(view?.childRunId); latestChild.current = view?.childRunId
  const { workspaceId, conversationId, parentRunId, jobId } = identity
  const scope = `${workspaceId}:${conversationId}:${parentRunId}:${jobId}`
  useEffect(() => {
    let disposed = false, reading = false, requested = 0, reload = true
    let current: ExecutionDelegationChildDetail | null = null, runId = view?.childRunId
    const pendingSteering = new Set<string>()
    setDetail(null); setLoading(true); setError('')
    const update = (projection: ExecutionProjection) => {
      if (!current || projection === current.projection) return
      current = { ...current, projection }; setDetail(current)
    }
    const trackSteering = (event: ExecutionEvent) => {
      if (event.runId === (latestChild.current ?? runId) && event.source === 'builtin' && event.type === 'text'
        && event.data.status === 'accepted' && event.itemId.startsWith('steering:')) pendingSteering.add(event.itemId.slice('steering:'.length))
    }
    const hasNewSteering = () => {
      if (!pendingSteering.size) return false
      for (const message of current?.run?.steering ?? []) pendingSteering.delete(message.submissionId)
      return pendingSteering.size > 0
    }
    const consume = () => {
      if (reading || disposed || !api.delegationChild || (!reload && !hasNewSteering() && (!current || requested <= current.projection.cursor))) return
      reading = true
      void (async () => {
        if (reload || hasNewSteering()) {
          reload = false
          pendingSteering.clear()
          const next = await api.delegationChild!({ workspaceId, conversationId, parentRunId, jobId })
          if (disposed) return
          if (current && current.projection.conversationId === next.projection.conversationId
            && current.projection.cursor > next.projection.cursor) next.projection = current.projection
          current = next; runId = next.view.childRunId
          setDetail(next); setLoading(false); setError(''); onViewRef.current(next.view)
        }
        while (!disposed && current?.run && requested > current.projection.cursor) {
          const { conversationId, cursor } = current.projection
          const page = await api.events(conversationId, cursor, 100)
          if (disposed) return
          page.events.forEach(trackSteering)
          update(foldExecutionEvents(current.projection, page.events))
          if (current.projection.cursor <= cursor) {
            requested = cursor; setError('子任务的后续事件暂不可读取。'); break
          }
        }
      })().catch(() => { if (!disposed) { requested = 0; setLoading(false); setError('子任务详情暂不可读取，请重试。') } })
        .finally(() => { reading = false; if (!disposed && (reload || hasNewSteering())) consume() })
    }
    refreshRef.current = () => { reload = true; consume() }
    const unsubscribe = api.subscribe(event => {
      if (current?.run ? event.conversationId !== current.projection.conversationId : event.runId !== (latestChild.current ?? runId)) return
      trackSteering(event)
      requested = Math.max(requested, event.sequence)
      if (current?.run && event.sequence === current.projection.cursor + 1) update(foldExecutionEvents(current.projection, [event]))
      if (current && !current.run && latestChild.current) reload = true
      consume()
    })
    consume()
    return () => { disposed = true; unsubscribe(); refreshRef.current = () => {} }
  }, [api, workspaceId, conversationId, parentRunId, jobId])
  const awaitingChildRun = detail?.run === null
  const loadedChildRunId = detail?.view.childRunId
  useEffect(() => {
    if (awaitingChildRun && view?.childRunId && loadedChildRunId !== view.childRunId) refreshRef.current()
  }, [awaitingChildRun, loadedChildRunId, view?.childRunId])

  const current = view ?? detail?.view
  const terminal = current?.terminal || current?.stopped
  const readOnly = current?.executionKind === 'readonly'
  const stopOnly = readOnly || current?.executionKind === 'acp'
  const resumeFrom = terminal && !current?.childRunId ? current?.resumedFrom : undefined
  const canResume = !!(api.delegationResume && (current?.childRunId || resumeFrom))
  const perform = async (action: 'stop' | 'message' | 'resume') => {
    if (busy || (action !== 'stop' && stopOnly) || (action === 'resume' && !canResume)) return
    const text = draft.trim()
    if (action !== 'stop' && !text) return
    onBusy(true); setError(''); setNotice('')
    try {
      let next: ExecutionDelegationChildView
      if (action === 'stop') next = await api.delegationStop!(identity)
      else {
        const source = action === 'resume' && resumeFrom ? { ...identity, parentRunId: resumeFrom.runId, jobId: resumeFrom.jobId } : identity
        const submissionScope = `${scope}:${source.parentRunId}:${source.jobId}`
        let submission = pendingSubmissions.get(submissionScope)
        if (submission?.action !== action || submission.text !== text) {
          submission = { action, text, id: crypto.randomUUID() }; pendingSubmissions.set(submissionScope, submission)
        }
        const input = { ...source, text, submissionId: submission.id }
        next = action === 'message' ? await api.delegationMessage!(input) : await api.delegationResume!(input)
        if (pendingSubmissions.get(submissionScope)?.id === submission.id) pendingSubmissions.delete(submissionScope)
        if (action !== 'resume' || next.childRunId) onAcceptedDraft(text)
      }
      onView(next, action === 'resume')
      if (action === 'resume' && !next.childRunId && next.terminal) return
      setNotice(action === 'stop' ? '已提交这个子任务的停止请求。' : action === 'message' ? '已提交补充消息。' : '已沿这个子任务的记录继续。')
    } catch (failure) { setError(failure instanceof Error ? failure.message : '子任务操作没有提交，请重试。') }
    finally { onBusy(false) }
  }
  const readBlob = useMemo(() => detail ? (ref: Parameters<ExecutionDesktopAPI['blob']>[1]) => api.blob(detail.projection.conversationId, ref) : undefined,
    [api, detail?.projection.conversationId])
  const region = current?.target?.region ?? current?.frame
  const readArtifact = async (name: string) => {
    if (!api.delegationArtifact || artifactBusy) return
    setArtifactBusy(true); setError('')
    try { setArtifact(await api.delegationArtifact({ ...identity, name })) }
    catch (failure) { setError(failure instanceof Error ? failure.message : '候选内容暂不可读取，请重试。') }
    finally { setArtifactBusy(false) }
  }
  const retryDetails = () => { setError(''); setLoading(true); refreshRef.current() }
  if (!current) return <section className="execution-delegation__detail" aria-label="子任务详情" aria-busy={loading}>
    <header><strong>子任务详情</strong><button type="button" onClick={onClose}>关闭子任务</button></header>
    {error ? <><DismissibleError message={error} /><button type="button" onClick={retryDetails}>重读详情</button></> : <p>正在读取子任务…</p>}
  </section>
  return <section className="execution-delegation__detail" aria-label="子任务详情" aria-busy={loading}>
    <header><strong>{readableExecutionData(current.goal)}</strong><button type="button" onClick={onClose}>关闭子任务</button></header>
    <p role="status">{childStatus(current)}{current.role ? ` · ${readableExecutionData(current.role)}` : ''}</p>
    {current.target && <dl className="execution-delegation__target"><dt>目标</dt><dd>{readableExecutionData(current.target.project ? `${current.target.project} / ${current.target.path}` : current.target.path)}</dd>
      {region && <><dt>区域</dt><dd>宽 {region.width} × 高 {region.height} · 位置 {region.transform[4]}, {region.transform[5]}</dd></>}</dl>}
    {current.reason && <p className="execution-delegation__note">{readableExecutionData(current.reason)}</p>}
    {loading && <p>正在读取子任务…</p>}
    {error && <><DismissibleError message={readableExecutionData(error)} /><button type="button" onClick={retryDetails}>重读详情</button></>}
    {detail?.run?.steering?.length ? <details className="execution-delegation__messages"><summary>补充与协作消息（{detail.run.steering.length}）</summary>
      {detail.run.steering.map(message => <article key={message.submissionId}><strong>{message.senderRunId ? '协作消息' : '你的补充'}</strong><p>{readableExecutionData(message.text)}</p></article>)}</details> : null}
    {detail && !stopOnly && <div className="execution-assistant__history execution-delegation__timeline"><ExecutionTimeline projection={detail.projection} readBlob={readBlob} delegation={delegation} /></div>}
    {(!current.published?.length || current.documentDelivery || current.artifacts.length > 0) && <section aria-label="子任务成果" className="execution-delegation__candidates"><strong>{readOnly ? '分析报告' : '成果'}</strong>
      {current.documentDelivery && <p role="status">{current.documentDelivery.status === 'committed' ? '正式文档已提交' : '正式文档内容未变化'}</p>}
      {current.artifacts.length > 0 && <ul>{current.artifacts.map(artifact => <li key={artifact.name}>{artifact.name} <small>{artifact.byteLength} 字节</small>
        {current.executionKind !== 'acp' && api.delegationArtifact && <button type="button" disabled={artifactBusy} onClick={() => void readArtifact(artifact.name)}>{readOnly ? '查看报告' : '查看候选'}：{artifact.name}</button>}</li>)}</ul>}
      {!current.documentDelivery && !current.published?.length && !current.artifacts.length && <p>{terminal ? '本轮没有可交付的文件。' : '成果生成后会显示在这里。'}</p>}
      {artifact && <section aria-label={readOnly ? '报告内容' : '候选内容'}><header><strong>{artifact.name}</strong><button type="button" onClick={() => setArtifact(null)}>{readOnly ? '关闭报告' : '关闭候选'}</button></header>
        {artifact.text === null ? <p>这份文件不支持文本预览。</p> : <pre>{artifact.text}</pre>}</section>}
    </section>}
    {stopOnly ? <>
      {!terminal && api.delegationStop && <button type="button" disabled={busy} onClick={() => void perform('stop')}>{readOnly ? '停止这项分析' : '停止这个子任务'}</button>}
      {notice && <p role="status">{notice}</p>}
    </> : <form className="execution-delegation__composer" onSubmit={event => { event.preventDefault(); void perform(terminal ? 'resume' : 'message') }}>
      <label>{terminal ? '续接要求' : '补充消息'}<textarea aria-label={terminal ? '子任务续接要求' : '给子任务补充消息'} rows={2} disabled={busy} value={draft} onChange={event => { onDraft(event.target.value); setNotice('') }} /></label>
      <div><button type="submit" disabled={busy || !draft.trim() || (terminal ? !canResume : !api.delegationMessage)}>{terminal ? '继续这个子任务' : '发送给这个子任务'}</button>
        {!terminal && <button type="button" disabled={busy || !api.delegationStop} onClick={() => void perform('stop')}>停止这个子任务</button>}</div>
      {terminal && !current.childRunId && !resumeFrom && <p className="execution-delegation__note">这项子任务尚未启动，无法继续子会话。请回到主对话，让果铃AI重新准备材料后重试。</p>}
      {notice && <p role="status">{notice}</p>}
    </form>}
  </section>
}

/** Old receipts keep a reference to the same job. Read a blob only on expansion. */
function legacyJob(output?: string): string | undefined {
  if (!output) return
  try {
    const result = JSON.parse(output)
    if (result?.data?.status === 'accepted' && result.data.submissionId) return
    const job = result?.data?.job ?? result?.data?.jobId
    if (result?.kind === 'read' && typeof job === 'string' && job) return job
  } catch { /* The generic tool result remains available. */ }
}

export function ExecutionDelegationCard({ delegation, conversationId, item }: {
  delegation: ExecutionDelegationTimeline; conversationId: string; item: Pick<ExecutionItem, 'runId' | 'itemId' | 'data'>
}) {
  const { api, workspaceId, ownerConversationId, interaction, onInteraction } = delegation
  const key = `${item.runId}:${item.itemId}`
  const projected = item.data.delegationChild
  const response = interaction.views[key]
  const [oldJob, setOldJob] = useState<{ jobId: string } | null>()
  const sameJob = response?.view.jobId === projected?.jobId
  const newerResponse = response && (!projected || (sameJob
    ? response.view.updatedAt && projected.updatedAt ? response.view.updatedAt > projected.updatedAt : response.projected === projected
    : response.resumed && response.projected?.jobId === projected.jobId))
  const child = newerResponse ? sameJob ? { ...projected, ...response.view } : response.view : projected
  const published = item.data.delegationPublishedFiles ?? child?.published
  const current = child && published ? { ...child, published } : child
  const readOnly = current?.executionKind === 'readonly' || item.data.toolName === 'delegate.readonly'
  const { drafts, busyChildren, pendingSubmissions, selected } = interaction
  const expanded = selected[conversationId] === key
  const ref = item.data.outputRef
  const inlineLegacyJob = useMemo(() => legacyJob(item.data.output), [item.data.output])
  const jobId = current?.jobId ?? item.data.jobId ?? inlineLegacyJob ?? oldJob?.jobId
  useEffect(() => {
    if (!expanded || jobId || !ref) return
    let current = true
    void api.blob(conversationId, ref).then(output => {
      if (!current) return
      const jobId = legacyJob(output); setOldJob(jobId ? { jobId } : null)
    }).catch(() => { if (current) setOldJob(null) })
    return () => { current = false }
  }, [api, conversationId, expanded, jobId, ref])
  if (!api.delegationChild || !jobId && !ref && !current) return null
  const close = () => onInteraction(value => value.selected[conversationId] === key
    ? { ...value, selected: { ...value.selected, [conversationId]: undefined } } : value)
  const formal = current?.documentDelivery?.status === 'committed' ? '已提交' : current?.documentDelivery?.status === 'no-change' ? '内容未变化' : undefined
  const status = published?.length && (!current || current.status === 'ready') ? '已保存' : formal
    ?? (current ? childStatus(current) : readOnly ? '' : statusLabel(item.data.status ?? ''))
  return <section className="execution-delegation" aria-label="子任务">
    <button className="execution-delegation__summary" type="button" aria-expanded={expanded}
      onClick={() => { if (expanded) close(); else onInteraction(value => ({ ...value, selected: { ...value.selected, [conversationId]: key } })) }}>
      <span>{current ? `${readOnly ? '只读分析：' : ''}${readableExecutionData(current.goal)}` : readOnly ? '查看只读分析' : '查看子任务'}</span><small>{status}{!readOnly && !formal && !current?.published?.length && current?.artifacts.length ? ` · ${current.artifacts.length} 份候选` : ''}</small>
    </button>
    {!!published?.length && <div className="execution-timeline__group-files">{published.map(file => <button type="button" key={file.operationId} title={file.path}
      onClick={() => dispatchRevealInExplorer({ path: file.path, kind: 'file', open: true })}>打开已保存文件：{readableExecutionData(file.name)}</button>)}</div>}
    {expanded && !jobId && (oldJob === null ? <DismissibleError message="原子任务回执暂不可读取。" /> : <p>正在读取子任务…</p>)}
    {expanded && jobId && <ChildDetail key={jobId} api={api} delegation={delegation}
      identity={{ workspaceId, conversationId: ownerConversationId, parentRunId: current?.parentRunId ?? item.runId, jobId }} view={current}
      pendingSubmissions={pendingSubmissions} draft={drafts[key] ?? ''} busy={busyChildren.has(key)}
      onDraft={text => onInteraction(value => ({ ...value, drafts: { ...value.drafts, [key]: text } }))}
      onAcceptedDraft={text => onInteraction(value => value.drafts[key]?.trim() === text
        ? { ...value, drafts: { ...value.drafts, [key]: '' } } : value)}
      onBusy={busy => onInteraction(value => { const next = new Set(value.busyChildren); if (busy) next.add(key); else next.delete(key); return { ...value, busyChildren: next } })}
      onView={(view, resumed) => onInteraction(value => {
        const previous = value.views[key]
        if (!resumed && previous?.resumed && previous.view.jobId !== view.jobId && previous.projected?.jobId === view.jobId) return value
        if (view === projected || previous?.view === view) return value
        return { ...value, views: { ...value.views, [key]: { view, projected,
          resumed: resumed || previous?.resumed && previous.view.jobId === view.jobId } } }
      })} onClose={close} />}
  </section>
}
