import { Redo2, Sparkles, Undo2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { QuickBarButton } from '../../editing/quickbar/SelectionQuickBar'
import { DismissibleError } from '../../ui/DismissibleError'
import type { ExecutionSelectionTarget } from '../../../shared/workbench/executionDesktop'
import { ExecutionApprovalCard } from '../ExecutionApprovalCard'
import { ExecutionQuestionCard } from '../ExecutionQuestionCard'
import type { SelectionCapture } from '../SelectionContextController'
import { CardModelRequired, elementCardKey, elementCards, keptCurrentText, useElementCard, type ElementCardEntry, type ElementCardEntryState } from './elementCardController'
import './elementCards.css'
import { ExecutionTimeline } from '../ExecutionTimeline'
import { ExecutionReplyContent } from '../ExecutionReplyContent'
import { RegionDraft, type RegionDraftHandle } from '../attachments/RegionDraft'
import { regionNumber } from '../attachments/regionDraftModel'
import { regionSummary } from '../../../shared/workbench/visualRegion'
import { documentReferenceLocation, documentScopeOptions, isMediaReference, projectSaveStatus, referenceIdentity } from '../composerReferences'

const STATE_LABEL: Record<ElementCardEntryState, string> = {
  sending: '发送中…', queued: '排队中', running: '进行中…', completed: '已完成', partial: '部分完成', failed: '未完成', stopped: '已停止', cancelled: '已取消',
}

/** The element's own AI card (M15): its requests and replies, questions and approvals, and an input for the next one. */
export function ElementAiCard({ embedded, cardKey, capture, onClose, onRebind, canRestrict = true, renderProposal, initialProposal, officeSelectionText }: { embedded?: boolean; cardKey: string; capture?(): Promise<SelectionCapture>; onClose(): void; onRebind?(): void; canRestrict?: boolean; renderProposal?(entry: ElementCardEntry): React.ReactNode; initialProposal?: React.ReactNode; officeSelectionText?: string }) {
  const card = useElementCard(cardKey)
  const [sending, setSending] = useState(false), [error, setError] = useState<string | CardModelRequired>('')
  const draft = card?.draft ?? ''
  const setDraft = (value: string) => elementCards.setDraft(cardKey, value)
  const [conflict, setConflict] = useState<{ direction: 'undo' | 'redo'; submissionId: string; fields: readonly string[] } | null>(null)
  const input = useRef<HTMLTextAreaElement>(null), body = useRef<HTMLDivElement>(null)
  const regionDraft = useRef<RegionDraftHandle>(null)
  const count = card?.entries.length ?? 0
  const follow = useRef(true)
  useEffect(() => { if (body.current && follow.current) body.current.scrollTop = body.current.scrollHeight }, [count, card?.projection.cursor, card?.entries])
  useEffect(() => { if (!embedded && card?.target === null) input.current?.focus() }, [cardKey, card?.kind, embedded])
  if (!card) return null
  const glx = card.target?.kind === 'course-instance' || card.target?.kind === 'course-surface'
  const current = glx && elementCards.focusedDocuments.find(item => item.documentId === card.documentId)
  const view = glx ? elementCards.referenceView(card.documentId) : undefined
  const options = current ? documentScopeOptions(current, current, true) : []
  const send = async () => {
    const text = draft.trim()
    if (!text || sending) return
    setSending(true); setError('')
    try { await elementCards.send(cardKey, text, capture) }
    catch (reason) { setError(reason instanceof CardModelRequired ? reason : reason instanceof Error ? reason.message : String(reason)) }
    finally { setSending(false) }
  }
  const revert = async (direction: 'undo' | 'redo', submissionId: string, force = false) => {
    setError(''); setConflict(null)
    try {
      const result = await elementCards.revert(cardKey, submissionId, direction, force)
      if (result.status === 'conflict') setConflict({ direction, submissionId, fields: result.fields })
      else if (result.status === 'unavailable') setError(result.message)
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }
  const question = card.question, approval = card.approval, text = card.kind === 'text', office = card.kind === 'office', studio = card.kind === 'studio', temporary = card.kind !== 'element'
  const baseline = card.target?.kind === 'html-author-field' && card.target.field === 'text' && card.target.record.kind === 'text'
    ? card.target.record.overrides.text ?? card.target.record.binding?.baseline : undefined
  const selectionText = office ? officeSelectionText : baseline?.trim()
  const showRegions = !studio && Boolean(window.desktopAPI?.captureAuthoringObservation || card.attachments.length || card.regionBusy || card.entries.some(entry => entry.attachments?.length))
  const cannotSendImages = card.attachments.length > 0 && !card.canReceiveImage
  const setup = error instanceof CardModelRequired && (embedded || !studio) && elementCards.openModelSettings
  const cardError = error instanceof CardModelRequired
    ? error.message + (setup ? '' : '请在对话栏的模型设置中选择连接和模型。')
    : error && error === card.entries.at(-1)?.failure ? '' : error || card.error || card.textLost
  const sendDisabled = !draft.trim() || sending || card.closing || card.unconfirmed || card.regionBusy || cannotSendImages ||
    temporary && (card.busy || Boolean(card.textLost))
  const insertNumber = (value: string) => {
    const node = input.current
    const start = node?.selectionStart ?? draft.length, end = node?.selectionEnd ?? start
    setDraft(draft.slice(0, start) + value + draft.slice(end))
    requestAnimationFrame(() => {
      if (!node?.isConnected) return
      node.focus({ preventScroll: true }); node.setSelectionRange(start + value.length, start + value.length)
    })
  }
  const undoTitle = card.undo ? `撤销 AI 对${card.undo.fields.join('、')}的修改` : card.undoUnavailable ?? '没有可撤销的 AI 修改'
  const redoTitle = card.redo ? `重做 AI 对${card.redo.fields.join('、')}的修改` : '没有可重做的 AI 修改'
  const process = { ...card.projection, items: card.projection.items.filter(item => {
    if (question?.question.compareText && item.runId === question.runId && (item.type === 'text' || item.data.question?.compareText)) return false
    return item.type !== 'text'
      || !card.entries.some(entry => entry.runId === item.runId && entry.reply === item.content.map(part => part.kind === 'text' ? part.text : '').join(''))
  }) }
  const perMessage = new Map<string, typeof process.items>()
  if (embedded) {
    const runs = new Set(card.entries.map(entry => entry.runId))
    process.items = process.items.filter(item => {
      if (!item.runId || !runs.has(item.runId)) return true
      const items = perMessage.get(item.runId) ?? []
      items.push(item)
      perMessage.set(item.runId, items)
      return false
    })
  }
  const timeline = (items?: typeof process.items) => items?.length ? <ExecutionTimeline projection={{ ...process, items }}
    readBlob={ref => window.desktopAPI!.execution!.blob(card.projection.conversationId, ref)} workspaceId={card.workspaceId ?? undefined} /> : null
  return <section className="element-ai-card" aria-label={`AI 修改：${card.label}`} onKeyDown={event => event.stopPropagation()}>
    <header className="element-ai-card__header">
      <Sparkles size={14} aria-hidden="true" />
      <strong title={card.label}>{card.label}</strong>
      {card.target && <><button type="button" aria-label="撤销这张卡的 AI 修改" title={undoTitle} disabled={!card.undo}
        onClick={() => { if (card.undo) void revert('undo', card.undo.submissionId) }}><Undo2 size={13} aria-hidden="true" /></button>
      <button type="button" aria-label="重做这张卡的 AI 修改" title={redoTitle} disabled={!card.redo}
        onClick={() => { if (card.redo) void revert('redo', card.redo.submissionId) }}><Redo2 size={13} aria-hidden="true" /></button></>}
      {text && onRebind && <button type="button" aria-label="重新选择文字并保留输入" title="重新选择文字并保留输入" onClick={onRebind}>重选</button>}
      {!embedded && <button type="button" className="element-ai-card__close" aria-label={temporary ? '关闭 AI 卡' : '收起 AI 卡'}
        disabled={card.closing || !glx && (card.busy || Boolean(card.question || card.approval))}
        title={glx ? '收起卡片，保留草稿和任务' : card.busy ? '任务结束后可关闭；可先停止任务' : '关闭（修改保留）'} onClick={onClose}>×</button>}
    </header>
    <div ref={body} className="element-ai-card__body" onScroll={event => { const node = event.currentTarget; follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 32 }}>
    {count === 0 && selectionText !== undefined &&
      <p className="element-ai-card__request" title={office ? officeSelectionText : baseline} style={office ? { whiteSpace: 'pre-wrap' } : undefined}>
        选中的文字「{selectionText.slice(0, 100).replace(/[\ud800-\udbff]$/, '')}{selectionText.length > 100 ? '…' : ''}」
      </p>}
    {timeline(process.items)}
    {conflict && <div className="element-ai-card__confirm" role="alertdialog" aria-label={conflict.direction === 'undo' ? '确认撤销' : '确认重做'}>
      <p>{conflict.fields.join('、')}在 AI 修改后又改过。仍要{conflict.direction === 'undo' ? '撤销' : '重做'}吗？这会覆盖后来的修改。</p>
      <div className="element-ai-card__actions">
        <button type="button" onClick={() => setConflict(null)}>取消</button>
        <button type="button" onClick={() => { void revert(conflict.direction, conflict.submissionId, true) }}>仍要{conflict.direction === 'undo' ? '撤销' : '重做'}</button>
      </div>
    </div>}
    {count === 0 && initialProposal ? <div className="element-ai-card__log"><div className="element-ai-card__reply">{initialProposal}</div></div> : count === 0
      ? <p className="element-ai-card__hint">{card.target?.kind === 'html-author-field' && card.target.field === 'src' ? '告诉 AI 怎么修改这张图片。'
        : card.kind === 'html-location' ? '已固定所选元素。AI 会参考这个位置修改当前网页，可能涉及其他内容。'
        : studio ? 'AI 会根据选中对象的属性提出修改。核对后可应用到原处，再继续编辑。' : office ? 'AI 会参考打开卡片时的选区，按你的要求修改文档。修改可在文档中撤销或重做。' : text ? '告诉 AI 怎么改这段文字，可以连续追问；选择仅修改选区可限定范围。关闭卡片后修改保留。'
        : glx && card.group ? `AI 会优先处理打开卡片时选定的 ${card.group.length} 个对象。改选画布上的对象不会改变这张卡的目标。`
        : '告诉 AI 怎么改它。AI 会优先处理这个对象，也可按要求协调同文档中的其他内容。'}</p>
      : <ol className="element-ai-card__log" aria-label="修改记录">
        {card.entries.map(entry => <li key={entry.submissionId} className="element-ai-card__entry" data-state={entry.state}>
          <p className="element-ai-card__request">{entry.text}</p>
          {entry.mediaNotice && <small className="element-ai-card__hint">{entry.mediaNotice}</small>}
          {entry.runId && timeline(perMessage.get(entry.runId))}
          {showRegions && entry.attachments?.map(ref => ref.region && <button key={ref.region.id ?? ref.attachmentId} type="button"
            className="element-ai-card__region" title={regionSummary(ref.region)}
            onClick={() => regionDraft.current?.reuse([ref], entry.submissionId)}>
            再引用选区{ref.region.number && regionNumber(ref.region.number)} · {ref.region.pageName ?? regionSummary(ref.region)}
          </button>)}
          <p className="element-ai-card__state">{keptCurrentText(card, entry) ? '已保留现句，建议未应用'
            : text && entry.state === 'partial' && entry.change?.state === 'none' && !entry.change.unavailable ? '未修改选区'
            : text && entry.state === 'completed' && entry.reply && entry.change?.state === 'none' ? '已回复，未修改选区'
            : text && entry.state === 'completed' && entry.change?.state === 'applied' ? '已应用修改'
            : text && entry.state === 'completed' && entry.change?.state === 'undone' ? '已撤销修改'
            : entry.queuePausedReason === 'user' ? '排队已暂停' : STATE_LABEL[entry.state]}</p>
          {entry.reply && <div className="element-ai-card__reply">{renderProposal?.(entry) ?? <ExecutionReplyContent text={entry.reply} />}</div>}
          {glx && entry.change && (entry.change.fields.length > 0 || entry.change.unavailable) &&
            <p className="element-ai-card__notice">{[...entry.change.fields, entry.change.unavailable].filter(Boolean).join(' · ')}</p>}
          {entry.change?.lostTexts?.length ? <p className="element-ai-card__notice" role="status">
            之前改过的文字“{entry.change.lostTexts.join('”“')}”在新页面里找不到原文，这些文字修改不再生效。</p> : null}
          {entry.failure && entry.state !== 'completed' && <DismissibleError className="element-ai-card__failure" message={entry.failure} />}
        </li>)}
      </ol>}
    {question && <ExecutionQuestionCard pending={question} onAnswer={answer => elementCards.answer(cardKey, question.runId, question.callId, answer)} />}
    {approval && <ExecutionApprovalCard key={`${approval.runId}:${approval.callId}`} pending={approval}
      readBlob={ref => window.desktopAPI!.execution!.blob(card.projection.conversationId, ref)}
      onDecide={decision => elementCards.approve(cardKey, approval.runId, approval.callId, decision)} />}
    {cardError && <DismissibleError className="element-ai-card__failure" message={cardError} onDismiss={() => setError('')}>
      {setup && <div className="element-ai-card__actions"><button type="button" onClick={() => {
        input.current?.focus({ preventScroll: true })
        setError('')
        setup()
      }}>打开模型设置</button></div>}
    </DismissibleError>}
    {card.refreshError && <div className="element-ai-card__failure">
      <DismissibleError message={card.refreshError} />
      <div className="element-ai-card__actions">
        <button type="button" onClick={() => elementCards.retryRefresh(cardKey)}>重试读取任务状态</button>
        {!temporary && <button type="button" disabled={sending || card.closing || card.unconfirmed}
          onClick={() => elementCards.dismiss(cardKey)}>收起卡片（任务保留）</button>}
      </div>
    </div>}
    </div>
    <form className="element-ai-card__form" onSubmit={event => { event.preventDefault(); void send() }}>
      {showRegions && <RegionDraft ref={regionDraft} owner={card.regionOwner} workspaceId={card.workspaceId ?? undefined}
        label={'浮卡 · ' + card.label} attachments={card.attachments} text={draft} report={setError}
        documents={elementCards.focusedDocuments} inputRef={input}
        disabled={sending || card.closing || card.unconfirmed} canReceiveImage={card.canReceiveImage} canLocate={false}
        allowMediaEdit={false} onFocusInput={() => input.current?.focus({ preventScroll: true })} onInsert={insertNumber}
        onChange={(next, previous) => elementCards.updateRegions(cardKey, card.regionOwner, next, previous)}
        onBusyChange={busy => elementCards.setRegionBusy(cardKey, card.regionOwner, busy)} />}
      <textarea ref={input} aria-label="AI 修改要求" value={draft} rows={2}
        placeholder={card.busy ? temporary ? '等 AI 改完再继续追问' : '可以继续提要求，会排在后面' : text ? '继续告诉 AI 怎么改' : '告诉 AI 怎么改'}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          if (!event.repeat && !sendDisabled) void send()
        }} />
      {!!card.references.length && <div aria-label="本卡固定引用" className="element-ai-card__actions">
        {card.references.map(reference => {
          const id = referenceIdentity(reference)
          const label = documentReferenceLocation(reference, view?.snapshot, view?.project) ?? reference.displayLabel ?? '全作'
          const status = isMediaReference(reference) && view?.snapshot.epoch === reference.epoch ? projectSaveStatus(view.snapshot) : undefined
          return <span key={id} style={{ maxWidth: '100%' }}>
            <button type="button" aria-label={'移除补充引用 ' + label} title={label}
              disabled={sending || card.closing || card.unconfirmed}
              style={{ maxWidth: '100%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
              onClick={() => elementCards.removeReference(cardKey, id)}>× {label}</button>
            {status && <small className="element-ai-card__hint">{status}</small>}
          </span>
        })}
      </div>}
      {!studio && card.kind !== 'html-location' && <div><label className="element-ai-card__scope"><input type="checkbox" checked={card.restrictToSelection}
        disabled={office && (!canRestrict || card.busy) || glx && (sending || card.unconfirmed)}
        onChange={event => elementCards.setSelectionRestriction(cardKey, event.target.checked)} />{glx ? '本次仅修改此选区' : '仅修改此选区'}</label>
        {current && <select aria-label="为本卡追加引用" title="仅提供参考，不改变修改范围" value=""
          style={{ maxWidth: '40%', float: 'right' }} disabled={sending || card.closing || card.unconfirmed}
          onChange={event => {
            const reference = options.find(item => item.id === event.currentTarget.value)?.target
            if (reference) elementCards.pinReference(cardKey, reference)
          }}>
          <option value="">追加引用</option>
          {options.map(option => <option key={option.id} value={option.id}
            disabled={!option.target || card.references.some(item => referenceIdentity(item) === referenceIdentity(option.target!))}>
            {option.label}
          </option>)}
        </select>}
      </div>}
      {glx && card.restrictToSelection && <small className="element-ai-card__hint">
        {card.target?.kind === 'course-surface' ? '写入范围为所在页原件。' : card.group?.length
          ? `只修改打开卡片时选定的 ${card.group.length} 个对象。` : '写入范围为所在对象。'}可读取已授权的相关材料。
      </small>}
      {baseline !== undefined && card.restrictToSelection &&
        <small className="element-ai-card__hint">等待时可继续编辑。改到同一句时保留你的文字。</small>}
      {office && !canRestrict && <small className="element-ai-card__hint">此选区可以作为参考，暂无法限定为精确修改范围。</small>}
      <div className="element-ai-card__actions">
        {card.unconfirmed && <button type="button" disabled={sending} onClick={() => {
          setSending(true); setError(''); void elementCards.confirmSend(cardKey).catch(reason => setError(reason instanceof Error ? reason.message : String(reason))).finally(() => setSending(false))
        }}>核对并继续原发送</button>}
        {card.busy && <button type="button" onClick={() => { void elementCards.stop(cardKey).catch(reason => setError(reason instanceof Error ? reason.message : String(reason))) }}>{card.entries.some(entry => entry.state === 'running') ? '停止当前' : card.entries.some(entry => entry.state === 'sending') ? '取消发送' : '取消排队'}</button>}
        {card.entries.some(entry => entry.state === 'running') && card.entries.some(entry => entry.state === 'queued') && <button type="button"
          onClick={() => { void elementCards.stop(cardKey, true).catch(reason => setError(String(reason))) }}>停止并暂停后续</button>}
        {card.entries.some(entry => entry.queuePausedReason === 'user') && <button type="button"
          onClick={() => { void elementCards.resumeQueue(cardKey).catch(reason => setError(String(reason))) }}>继续排队任务</button>}
        <button type="submit" disabled={sendDisabled}>{sending ? '发送中…' : '发送'}</button>
      </div>
    </form>
  </section>
}

/**
 * The quick bar's "AI 修改" for one element: it opens that element's card, which keeps its records while the file is
 * open. `capture` reads the element as selected at the moment of sending.
 */
export function ElementAiButton({ documentId, target, label, capture, disabledReason }: {
  documentId: string
  target: ExecutionSelectionTarget
  label: string
  capture(): Promise<SelectionCapture>
  disabledReason?: string | null
}) {
  const key = elementCardKey(documentId, target)
  // The card is registered after rendering: registering notifies the other views of cards.
  const latest = useRef(target); latest.current = target
  const targetJson = JSON.stringify(target)
  useEffect(() => { elementCards.ensure({ documentId, target: latest.current, label }) }, [documentId, targetJson, label])
  const card = useElementCard(key)
  const busy = Boolean(card?.busy || card?.question || card?.approval)
  // A jump from the top bar's indicator opens the card as soon as the element's quick bar is here.
  const [openToken, setOpenToken] = useState(0)
  useEffect(() => { if (elementCards.takeOpenRequest(key)) setOpenToken(value => value + 1) })
  useEffect(() => { elementCards.registerCapture(key, capture); return () => elementCards.registerCapture(key, undefined) }, [key, capture])
  useEffect(() => { if (openToken) elementCards.reveal(key) }, [key, openToken])
  return <QuickBarButton label="AI 修改" text={busy ? 'AI 进行中' : 'AI 修改'} icon={<Sparkles size={14} />}
    disabled={Boolean(disabledReason)} onClick={() => elementCards.reveal(key)} />
}
