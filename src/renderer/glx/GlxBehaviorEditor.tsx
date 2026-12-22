import { useImperativeHandle, useMemo, useReducer, useRef, useState, type Ref } from 'react'
import { ChevronDown, Code2, MousePointerClick, Sparkles, X } from 'lucide-react'
import type { EditorHit } from './glxSourceEditing'
import { glxBehaviorAt, glxBehaviorOutlets } from './glxBehavior'
import { decimal } from './useGlxInspectorDrafts'
import './glxBehavior.css'

export interface GlxBehaviorHandle { flush(): Promise<boolean> }
type TimingDraft = {
  text: string
  source: string
  hit?: EditorHit
  target: NonNullable<ReturnType<typeof glxBehaviorAt>>
  unconfirmed?: boolean
}
type Props = {
  ref?: Ref<GlxBehaviorHandle>
  onDirtyChange?(dirty: boolean): void
  source: string
  hit?: EditorHit
  pages: readonly { id: string; title: string }[]
  pageId: string
  outlets?: readonly { id: string; pageId: string; cameraId?: string }[]
  sharedCount?: number
  onSource(source: string): void | Promise<void>
  onOutlet?(id: string, pageId: string): void | Promise<void>
  onCode?(): void
  disabled?: boolean
}

export function GlxBehaviorEditor({
  source, hit, pages, pageId, outlets, sharedCount, onSource, onOutlet, onCode, disabled, ref, onDirtyChange,
}: Props) {
  const [open, setOpen] = useState(false)
  const [folded, setFolded] = useState<EditorHit>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const selected = useMemo(() => hit && glxBehaviorAt(source, hit), [source, hit])
  const exits = useMemo(() => glxBehaviorOutlets(source), [source])
  const draft = useRef<TimingDraft | null>(null)
  const composing = useRef(false)
  const pending = useRef<Promise<boolean> | null>(null)
  const [, redraw] = useReducer(n => n + 1, 0)
  const target = draft.current?.target ?? selected
  const duration = target?.emphasis?.duration
  const text = draft.current?.text ?? String(duration?.seconds ?? '')
  const locked = busy || disabled || !!draft.current
  function record(value: TimingDraft | null) {
    const changed = !!draft.current !== !!value
    draft.current = value
    if (changed) onDirtyChange?.(!!value)
    redraw()
  }
  function typeSeconds(text: string) {
    if (!target || !duration) return
    setError('')
    const base = draft.current ?? { source, hit, target }
    record(!composing.current && text === String(duration.seconds) && base.source === source && base.hit === hit
      ? null : { ...base, text, unconfirmed: false })
  }
  // Enter, blur, save and close all wait on the same source commit. A lost
  // receipt must not turn into a second write when the editor loses focus.
  function update(action: () => void | Promise<void>, submitted?: TimingDraft) {
    if (pending.current) return pending.current
    setError('')
    setBusy(true)
    pending.current = Promise.resolve().then(action).then(() => {
      if (submitted && draft.current === submitted) record(null)
      return !draft.current
    }, e => {
      if (submitted) submitted.unconfirmed = true
      setError((e instanceof Error ? e.message : '互动未写入。') + (submitted ? ' 输入已保留，回车重试或 Esc 取消。' : ''))
      return false
    }).finally(() => { pending.current = null; setBusy(false) })
    return pending.current
  }
  function flush(explicit = false): Promise<boolean> {
    if (pending.current) return pending.current
    const item = draft.current
    if (!item) return Promise.resolve(true)
    const value = item.text.trim()
    if (composing.current) setError('请先完成输入法选字。')
    else if (item.source !== source || item.hit !== hit || !duration) setError('原件或选择已变化。输入已保留，按 Esc 取消。')
    else if (!decimal.test(value) || !Number.isFinite(Number(value)) || Number(value) < 0)
      setError('请填完非负秒数，或按 Esc 取消。')
    else if (item.unconfirmed && !explicit) return Promise.resolve(false)
    else if (Number(value) === duration.seconds) {
      record(null)
      setError('')
      return Promise.resolve(true)
    } else return update(() => onSource(duration.write(Number(value))), item)
    return Promise.resolve(false)
  }
  useImperativeHandle(ref, () => ({ flush: () => flush() }))
  if (!target && !exits.length) return null
  const destination = (label: string, current: string, change: (id: string) => void | Promise<void>, unavailable = false) =>
    <select aria-label={label} value={current} disabled={locked || unavailable}
      onChange={e => { const id = e.currentTarget.value; void update(() => change(id)) }}>
      <option value="">{current ? '解除跳转' : '选择目标页'}</option>
      {current && !pages.some(page => page.id === current) && <option value={current}>目标已移除</option>}
      {pages.map((page, index) => (page.id !== pageId || current === page.id) &&
        <option key={page.id} value={page.id}>{index + 1} · {page.title}</option>)}
    </select>
  const show = !!draft.current || (target ? folded !== hit : open)
  return <section className="glx-behavior" aria-label="互动与动画"
    onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    {!target && <button type="button" aria-label="互动出口" aria-expanded={show} onClick={() => setOpen(!open)}>
      <MousePointerClick />互动出口 · {exits.length}<ChevronDown /></button>}
    {target && !show && <button type="button" aria-expanded={false} onClick={() => setFolded(undefined)}>
      <MousePointerClick />互动与动画<ChevronDown /></button>}
    {show && <>
      {target && <>
        <header><MousePointerClick /><strong title={target.label}>{target.label}</strong>
          {onCode && <button type="button" aria-label="查看互动源码" title="查看互动源码" onClick={onCode}><Code2 /></button>}
          <button type="button" aria-label="收起互动与动画" title="收起" disabled={locked} onClick={() => setFolded(hit)}><ChevronDown /></button>
        </header>
        {target.issue && <small>{target.issue}</small>}
        {target.fixed && <label>单击跳转到{destination('单击跳转到', target.fixed.pageId,
          id => onSource(target.fixed!.write(id)))}</label>}
        {target.add && <button type="button" disabled={busy || disabled}
          onClick={() => void update(() => onSource(target.add!()))}><Sparkles />添加强调</button>}
        {target.emphasis && <>
          <div className="glx-behavior-motion">
            <Sparkles />强调
            {duration ? <label><input type="text" role="spinbutton" inputMode="decimal" aria-label="强调时长（秒）"
              aria-valuemin={0} aria-valuenow={decimal.test(text) && Number.isFinite(+text) ? +text : undefined}
              value={text} readOnly={busy} disabled={disabled}
              onChange={e => typeSeconds(e.currentTarget.value)}
              onCompositionStart={e => { composing.current = true; typeSeconds(e.currentTarget.value) }}
              onCompositionEnd={e => { composing.current = false; typeSeconds(e.currentTarget.value) }}
              onKeyDown={e => {
                if (busy || composing.current || e.nativeEvent.isComposing) return
                if (e.key === 'Escape') { e.stopPropagation(); record(null); setError('') }
                if (e.key === 'Enter') { e.preventDefault(); void flush(true) }
                if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && decimal.test(text)) {
                  e.preventDefault()
                  typeSeconds(String(Math.max(0, Math.round((Number(text) + (e.key === 'ArrowUp' ? .05 : -.05)) * 1e6) / 1e6)))
                }
              }}
              onBlur={() => void flush()} /> 秒</label> : <small>时长由源码控制</small>}
            {target.emphasis.remove && <button type="button" aria-label="移除强调" title="移除强调" disabled={locked}
              onClick={() => void update(() => onSource(target.emphasis!.remove!()))}><X /></button>}
          </div>
          <small>{target.fixed?.pageId || target.outlet ? '强调完成后跳转 · ' : ''}下次触发生效</small>
        </>}
        {!!sharedCount && sharedCount > 1 && !target.issue &&
          <small>原件修改会同步到 {sharedCount} 处放置</small>}
      </>}
      {exits.length > 0 && <div className="glx-behavior-exits">
        <small>仅当前放置</small>
        {exits.map(id => {
          const edge = outlets?.find(item => item.id === id)
          return <label key={id}><span title={id}>{id}</span>
            {destination(`出口 ${id} 跳转到`, edge?.pageId ?? '', value => onOutlet?.(id, value), !onOutlet)}
            {edge?.cameraId && <small>镜头 · {edge.cameraId}</small>}
          </label>
        })}
      </div>}
      {error && <small role="alert">{error}</small>}
    </>}
  </section>
}
