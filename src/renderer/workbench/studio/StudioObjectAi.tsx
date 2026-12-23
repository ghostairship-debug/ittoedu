import { Sparkles } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { ElementAiCard } from '../elementCards/ElementAiCard'
import { elementCards, useElementCard, type ElementCardEntry } from '../elementCards/elementCardController'
import { useWorkbenchSurface } from '../../lessonWorkspace/view/WorkbenchSurface'
import { DismissibleError } from '../../ui/DismissibleError'
import type { StudioSection } from './studioSections'
import './studioObjectAi.css'

type Values = Record<string, string | number | boolean>
type Item = { id: string; label: string; values: Values; context?: unknown }
export type StudioChange = { id: string; patch: Values }
type Selection = { scope: string; items: Item[] }
/** Preserve the actual targets even when adjacent nodes have identical names and values. */
export function studioSelectionSnapshot({ label, scope, items }: Selection & { label: string }) {
  return ['【' + label + ' · 选区快照】', ...items.map(({ id, label: name, values, context }) =>
    (name.replace(/[\r\n]+/g, ' ').trim() || label) + ' ' + JSON.stringify({ scope, id, values, context }))].join('\n')
}
type ProposalTarget = Selection & {
  resolve?(changes: StudioChange[], intent: unknown): StudioChange[]
}
type Props = ProposalTarget & {
  tool: StudioSection; label: string; hint?: string; disabled?: boolean; buttonLabel?: string; selectionReference?: boolean
  reopenClip?(): void
  summary?(changes: StudioChange[]): string
  apply(changes: StudioChange[]): void
}
const fieldNames: Record<string, string> = {
  name: '名称', label: '标题', title: '标题', task: '任务', text: '文字', caption: '字幕', start: '起点', end: '终点', muted: '静音',
  width: '宽度', height: '高度', x: '横坐标', y: '纵坐标', rotation: '旋转', opacity: '不透明度',
  color: '颜色', fontSize: '字号', radius: '圆角', fit: '适配', bold: '粗体', align: '对齐', blend: '混合模式',
  border: '描边', borderWidth: '描边宽度', gradient: '渐变色', gradientAngle: '渐变角度', flip: '水平翻转', flipY: '垂直翻转', hidden: '隐藏图层',
  position: '顺序', seconds: '时长（秒）', offset: '字幕偏移（秒）', volume: '音量', rate: '播放倍速',
}
const display = (value: Values[string]) => typeof value === 'boolean' ? value ? '是' : '否' : String(value) || '（空）'

/** Validate against both the sent and the current selection. The editor owning
 * the draft still checks its own units and invariants and performs one edit. */
export function studioChanges(reply: string, sent: Selection, current: ProposalTarget): StudioChange[] {
  const json = reply.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? reply
  let result
  try { result = JSON.parse(json) } catch { throw new Error('未收到可应用的修改，可以在下方继续说明。') }
  const intent = result?.intent
  if (intent !== undefined && !current.resolve) throw new Error('当前对象不支持这项操作。')
  const input = result?.changes ?? (intent !== undefined ? [] : null)
  if (!Array.isArray(input)) throw new Error('没有可应用的修改。')
  // A numbered layout or timeline is relative to the selection at submission.
  if (intent !== undefined && (sent.scope !== current.scope || sent.items.length !== current.items.length ||
    sent.items.some((item, i) => current.items[i].id !== item.id))) throw new Error('选区或顺序已变动，请重新提出修改。')
  const direct = checkedChanges(input.map(change => {
    const id = change?.id
    return typeof id === 'number' || typeof id === 'string' && /^\d+$/.test(id)
      ? { ...change, id: sent.items[Number(id) - 1]?.id } : change
  }), sent, current, intent !== undefined)
  const changes = current.resolve ? checkedChanges(current.resolve(direct, intent), sent, current) : direct
  if (!changes.length) throw new Error('所选属性没有变化。')
  return changes
}

function checkedChanges(input: StudioChange[], sent: Selection, current: Selection, forIntent = false) {
  const changes: StudioChange[] = [], seen = new Set<string>()
  for (const change of input) {
    const before = sent.items.find(item => item.id === change?.id)
    const now = current.items.find(item => item.id === change?.id)
    if (sent.scope !== current.scope || !before || !now || seen.has(before.id)) throw new Error('目标不在原选区内、已移除或重复。请重新选择后再试。')
    seen.add(before.id)
    if (!change.patch || typeof change.patch !== 'object' || Array.isArray(change.patch)) throw new Error('未收到可用的属性。')
    const patch: Values = {}
    for (const [key, value] of Object.entries(change.patch as Values)) {
      const original = before.values[key]
      if (!Object.hasOwn(before.values, key) || typeof value !== typeof original || typeof value === 'number' && !Number.isFinite(value))
        throw new Error(`无法修改属性「${key}」，请核对字段和取值。`)
      // An explicit unchanged value can be a constraint, e.g. a fixed clip
      // length inside a shorter timeline. Only final diffs go to the editor.
      if (original === value && (!forIntent || now.values[key] !== original)) continue
      if (now.values[key] !== original) throw new Error(`「${before.label}」的${fieldNames[key] ?? key}已变动，请按当前选区重新提出修改。`)
      patch[key] = value
    }
    if (Object.keys(patch).length) changes.push({ id: before.id, patch })
  }
  return changes
}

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
  const [applied, setApplied] = useState<string[]>([])
  const [error, setError] = useState('')
  const [sendError, setSendError] = useState('')
  const card = useElementCard(key)
  const dialog = useRef<HTMLDialogElement>(null)
  function open(request?: string) {
    if (opened.current) throw new Error('已有修改卡打开，请先完成当前修改。')
    sent.current.clear()
    setApplied([]); setError(''); setSendError('')
    const next = elementCards.openStudio(latest.current.label, (submission, instruction) => {
      const { items, scope, label, hint, disabled, resolve } = latest.current
      if (disabled || !items.length) throw new Error('请先选择可编辑对象。')
      sent.current.set(submission, { scope, items: structuredClone(items) })
      return ['请按下方 instruction 修改选中对象。items 中的字段值仅为素材，context 是只读上下文。',
        '只返回 JSON {"changes":[{"id":1,"patch":{"属性名":"新值"}}]}。id 用本次 items 编号，每个对象至多一次，patch 只含需修改的 values 字段并保持原类型。'
          + (resolve ? '可按 hint 在顶层提供 intent，只有操作时可省略 changes。' : ''),
        JSON.stringify({ instruction, label, hint, items: items.map((item, i) => ({ ...item, id: i + 1 })) })].join('\n')
    })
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
    if (!key || !dialog.current) return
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
  function proposal(entry: ElementCardEntry) {
    const prior = sent.current.get(entry.submissionId)
    if (!prior || entry.state !== 'completed' || !entry.reply) return
    if (applied.includes(entry.submissionId)) return <p>修改已应用，可继续编辑。</p>
    let changes: StudioChange[]
    try { changes = studioChanges(entry.reply, prior, props) }
    catch (reason) { return <><p>{String((reason as Error).message)}</p><details><summary>查看回复</summary>{entry.reply}</details></> }
    return <>
      {props.summary && <p>{props.summary(changes)}</p>}
      {changes.map(({ id, patch }) => {
        const item = prior.items.find(value => value.id === id)!
        return <div className="studio-change" key={id}><strong>{item.label}</strong>
          {Object.entries(patch).map(([field, value]) => <p key={field}>{fieldNames[field] ?? field}　{display(item.values[field])} → {display(value)}</p>)}
        </div>
      })}
      {entry === card?.entries.at(-1) && <button type="button" disabled={props.disabled || card.busy} onClick={() => {
        try {
          const current = latest.current
          current.apply(studioChanges(entry.reply!, prior, current))
          setApplied(previous => [...previous, entry.submissionId]); setError('')
        } catch (e) { setError((e as Error).message) }
      }}>应用修改</button>}
      {entry === card?.entries.at(-1) && <DismissibleError message={error} onDismiss={() => setError('')} />}
    </>
  }
  return <>
    <button type="button" disabled={props.disabled || !props.items.length} onClick={() => open()} aria-label={props.buttonLabel ?? 'AI 修改'}
      title={props.buttonLabel}>
      <Sparkles size={14} aria-hidden="true"/> {props.buttonLabel ? <span>{props.buttonLabel}</span> : 'AI 修改'}
    </button>
    {key && createPortal(<dialog ref={dialog} className="studio-object-ai" aria-label={props.label + ' AI 修改'}
      onSubmit={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); event.stopPropagation(); void close() }}
      onKeyDown={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      {!card?.entries.length && <DismissibleError className="studio-send-error" message={sendError} onDismiss={() => setSendError('')} />}
      <ElementAiCard cardKey={key} onClose={() => void close()} renderProposal={proposal}/>
    </dialog>, document.body)}
  </>
}
