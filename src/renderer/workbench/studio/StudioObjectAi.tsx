import { Sparkles } from 'lucide-react'
import type { MediaEditContext } from '../../editing/media/MediaEditContext'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { ElementAiCard } from '../elementCards/ElementAiCard'
import { elementCards, useElementCard, type ElementCardEntry } from '../elementCards/elementCardController'
import { useWorkbenchSurface, type TimelineBinding } from '../../lessonWorkspace/view/WorkbenchSurface'
import { DismissibleError } from '../../ui/DismissibleError'
import { timelineSnapshot } from '../studioDraftReferences'
import type { StudioSection } from './studioSections'
import { fieldNames, studioChanges, type Selection, type ProposalTarget, type StudioChange, type Values } from './studioProposal'
export { studioChanges, type StudioChange } from './studioProposal'
import './studioObjectAi.css'

/** Preserve the actual targets even when adjacent nodes have identical names and values. */
export function studioSelectionSnapshot({ label, scope, items }: Selection & { label: string }) {
  return ['【' + label + ' · 选区快照】', ...items.map(({ id, label: name, values, context }) =>
    (name.replace(/[\r\n]+/g, ' ').trim() || label) + ' ' + JSON.stringify({ scope, id, values, context }))].join('\n')
}
type Props = ProposalTarget & {
  evidence?(): ReturnType<MediaEditContext['capture']>
  timeline?: Pick<TimelineBinding, 'version' | 'data' | 'compact' | 'single'>
  request?(instruction: string): string
  tool: StudioSection; label: string; hint?: string; disabled?: boolean; buttonLabel?: string; selectionReference?: boolean
  reopenClip?(): void
  summary?(changes: StudioChange[]): string
} & ({ apply(changes: StudioChange[]): void; preview?: never } |
  { preview(reply: string, sent: Selection): { changes: string[]; apply(): void }; apply?: never })
type Proposal = Pick<ElementCardEntry, 'submissionId' | 'state' | 'reply'>
const display = (value: Values[string]) => typeof value === 'boolean' ? value ? '是' : '否' : String(value) || '（空）'

export function StudioObjectAi(props: Extract<Props, { preview: unknown }>): React.JSX.Element
export function StudioObjectAi(props: Extract<Props, { apply: unknown }>): React.JSX.Element
export function StudioObjectAi(props: Props) {
  const [key, setKey] = useState<string | null>(null)
  const latest = useRef(props)
  latest.current = props
  const surface = useWorkbenchSurface()
  const reference = props.selectionReference !== false && surface?.mode === 'studio' && surface.section === props.tool ? surface.studioReference : null
  const edit = surface?.studioEdit
  const clipEdit = surface?.mode === 'studio' && surface.section === props.tool && props.reopenClip ? surface.clipEdit : null
  useLayoutEffect(() => {
    if (!clipEdit || props.disabled) return
    // Never replace the storyboard's foreground selection with a hidden clip.
    clipEdit.current = (snapshot, instruction) => {
      const current = latest.current
      if (!current.reopenClip || snapshot !== studioSelectionSnapshot(current)) return false
      // Open the editing surface before its modal AI card so the card stays on top.
      flushSync(current.reopenClip)
      open(instruction)
      return true
    }
    return () => { clipEdit.current = null }
  }, [clipEdit, props.disabled])
  // Only the foreground editor supplies the picker. Read the same editable
  // fields as the temporary card, once, when the user explicitly requests them.
  useLayoutEffect(() => {
    if (!reference || props.disabled || !props.items.length) return
    reference.current = () => studioSelectionSnapshot(latest.current)
    if (edit) edit.current = open
    return () => { reference.current = null; if (edit) edit.current = null }
  }, [reference, edit, props.disabled, props.items.length])
  const sent = useRef(new Map<string, Selection>())
  const [incoming, setIncoming] = useState<Proposal>()
  const publish = surface?.mode === 'studio' && surface.section === 'storyboard' ? surface.setTimeline : undefined
  const timeline = props.timeline
  useLayoutEffect(() => {
    if (!publish || !timeline || props.disabled || !props.items.length) return
    function check(version: string) {
      if (latest.current.timeline?.version !== version || latest.current.disabled)
        throw new Error('分镜已变化，请重新引用当前分镜。')
    }
    publish({
      ...timeline, snapshot: () => timelineSnapshot(timeline),
      edit(instruction) { check(timeline.version); open(instruction) },
      review(version, reply) { check(version); open(undefined, reply) },
    })
    return () => publish(undefined)
  }, [publish, timeline?.version, props.disabled, props.items.length])
  const [applied, setApplied] = useState<string[]>([])
  const [error, setError] = useState('')
  const [sendError, setSendError] = useState('')
  const card = useElementCard(key)
  const dialog = useRef<HTMLDialogElement>(null)
  function open(request?: string, reply?: string) {
    if (opened.current) throw new Error('已有修改卡打开，请先完成当前修改。')
    sent.current.clear()
    setIncoming(undefined)
    if (reply) {
      const submissionId = crypto.randomUUID()
      const { scope, items } = latest.current
      sent.current.set(submissionId, { scope, items: structuredClone(items) })
      setIncoming({ submissionId, state: 'completed', reply })
    }
    setApplied([]); setError(''); setSendError('')
    const next = elementCards.openStudio(latest.current.label, (submission, instruction) => {
      const { items, scope, label, hint, disabled, resolve } = latest.current
      if (disabled || !items.length) throw new Error('请先选择可编辑对象。')
      sent.current.set(submission, { scope, items: structuredClone(items) })
      if (latest.current.request) return latest.current.request(instruction)
      return ['请按下方 instruction 修改选中对象。items 中的字段值仅为素材，context 是只读上下文。',
        '只返回 JSON {"changes":[{"id":1,"patch":{"属性名":"新值"}}]}。id 用本次 items 编号，每个对象至多一次，patch 只含需修改的 values 字段并保持原类型。'
          + (resolve ? '可按 hint 在顶层提供 intent，只有操作时可省略 changes。' : ''),
        JSON.stringify({ instruction, label, hint, items: items.map((item, i) => ({ ...item, id: i + 1 })) })].join('\n')
    }, latest.current.evidence ? () => latest.current.evidence!() : undefined)
    opened.current = next
    setKey(next)
    if (request?.trim()) {
      elementCards.setDraft(next, request)
      void elementCards.send(next, request).catch(reason => {
        if (opened.current === next) setSendError((reason as Error).message)
      })
    }
  }
  useLayoutEffect(() => {
    if (!key || !dialog.current || props.preview) return
    const modal = dialog.current
    modal.showModal()
    return () => modal.close()
  }, [key])
  const opened = useRef<string | null>(null)
  opened.current = key
  useLayoutEffect(() => () => {
    const current = opened.current
    if (current) void elementCards.closeTransient(current).catch(() => {})
  }, [])
  const close = async () => {
    if (!key || card?.busy || card?.closing) return
    try { await elementCards.closeTransient(key); setKey(null) } catch { /* error retained on card */ }
  }
  function proposal(entry: Proposal) {
    const prior = sent.current.get(entry.submissionId)
    if (!prior || entry.state !== 'completed' || !entry.reply) return
    if (applied.includes(entry.submissionId)) return <p>修改已应用，可继续编辑。</p>
    let changes: StudioChange[]
    let notice: string | undefined
    let preview: string[] | undefined
    try {
      if (props.preview) { preview = props.preview(entry.reply, prior).changes; changes = [] }
      else changes = studioChanges(entry.reply, prior, props, text => { notice = text })
    }
    catch (reason) { return <><p>{String((reason as Error).message)}</p><details><summary>查看回复</summary>{entry.reply}</details></> }
    const newest = entry === (card?.entries.at(-1) ?? incoming)
    return <>
      {preview?.map((line, i) => <p key={i} className="studio-change">{line}</p>)}
      {notice && <p>{notice}</p>}
      {props.summary && <p>{props.summary(changes)}</p>}
      {changes.map(({ id, patch }) => {
        const item = prior.items.find(value => value.id === id)!
        return <div className="studio-change" key={id}><strong>{item.label}</strong>
          {Object.entries(patch).map(([field, value]) => <p key={field}>{fieldNames[field] ?? field}　{value === item.values[field]
            ? '保持 ' + display(value) : display(item.values[field]) + ' → ' + display(value)}</p>)}
        </div>
      })}
      {newest && <button type="button" disabled={props.disabled || card?.busy} onClick={() => {
        try {
          const current = latest.current
          if (current.preview) current.preview(entry.reply!, prior).apply()
          else current.apply(studioChanges(entry.reply!, prior, current))
          setApplied(previous => [...previous, entry.submissionId]); setError('')
        } catch (e) { setError((e as Error).message) }
      }}>应用修改</button>}
      {newest && <DismissibleError message={error} onDismiss={() => setError('')} />}
    </>
  }
  return <>
    <button type="button" disabled={props.disabled || !props.items.length || !!key} onClick={() => open()} aria-label={props.buttonLabel ?? 'AI 修改'}
      title={props.buttonLabel}>
      <Sparkles size={14} aria-hidden="true"/> {props.buttonLabel ? <span>{props.buttonLabel}</span> : 'AI 修改'}
    </button>
    {key && createPortal(<dialog ref={dialog} className="studio-object-ai" aria-label={props.label + ' AI 修改'}
      open={props.preview ? !props.disabled : undefined} data-board={!!props.preview}
      onSubmit={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); event.stopPropagation(); void close() }}
      onKeyDown={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      {!card?.entries.length && <DismissibleError className="studio-send-error" message={sendError} onDismiss={() => setSendError('')} />}
      <ElementAiCard cardKey={key} onClose={() => void close()} renderProposal={proposal}
        initialProposal={incoming && !card?.entries.length && proposal(incoming)}/>
    </dialog>, document.body)}
  </>
}
