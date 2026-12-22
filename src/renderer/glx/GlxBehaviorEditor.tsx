import { useImperativeHandle, useMemo, useReducer, useRef, useState, type Ref } from 'react'
import { ChevronDown, Code2, MousePointerClick, Play, Sparkles, X } from 'lucide-react'
import type { EditorHit } from './glxSourceEditing'
import { glxBehaviorAt, glxBehaviorOutlets } from './glxBehavior'
import { accents, previewMotion, type Accent, type AccentEdit } from './glxBehaviorMotion'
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
  mode?: 'action' | 'animation'
  getFrame?(): HTMLIFrameElement | null | undefined
  outlets?: readonly { id: string; pageId: string; cameraId?: string }[]
  sharedCount?: number
  onSource(source: string): void | Promise<void>
  onOutlet?(id: string, pageId: string): void | Promise<void>
  onCode?(): void
  disabled?: boolean
}

export function GlxBehaviorEditor({
  source, hit, pages, pageId, mode, getFrame, outlets, sharedCount, onSource, onOutlet, onCode, disabled, ref, onDirtyChange,
}: Props) {
  const [open, setOpen] = useState(false)
  const [folded, setFolded] = useState<EditorHit>()
  const [choice, choose] = useState<{ hit?: EditorHit; accent?: Accent; beat?: number }>()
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
  const destination = (label: string, current: string, change: (id: string) => void | Promise<void>, unavailable = false,
    primary = true) =>
    <select aria-label={label} value={current} disabled={locked || unavailable}
      size={mode === 'action' && primary ? Math.min(5, Math.max(2, pages.length)) : undefined}
      onChange={e => { const id = e.currentTarget.value; void update(() => change(id)) }}>
      <option value="">{current ? '解除跳转' : '选择目标页'}</option>
      {current && !pages.some(page => page.id === current) && <option value={current}>目标已移除</option>}
      {pages.map((page, index) => (page.id !== pageId || current === page.id) &&
        <option key={page.id} value={page.id}>{index + 1} · {page.title}</option>)}
    </select>
  const show = !!draft.current || (target ? folded !== hit : open)
  const steps = target?.emphasis?.steps
  const preset = choice?.hit === hit ? choice : undefined
  const beat = Math.min(preset?.beat ?? 0, (steps?.length ?? 1) - 1)
  const keys = Object.keys(accents) as Accent[]
  const accent = preset?.accent ?? keys.find(k => !steps?.[beat]?.includes(k)) ?? '强调'
  const grouped = steps && (steps.length > 1 || steps[0].length > 1)
  const title = grouped ? '总时长' : steps?.[0][0] ?? '强调'
  function preview() {
    if (!target?.path || !getFrame) return
    const seconds = duration ? Number(text) : .45
    if (composing.current || duration && !decimal.test(text) || !Number.isFinite(seconds) || seconds < 0) {
      setError('请填完非负秒数后再试。')
      return
    }
    setError('')
    void previewMotion(getFrame(), target.path, hit?.imageIndex, steps ?? [[accent]], seconds)
      .catch(e => setError(e.message))
  }
  function editMotion(operation: AccentEdit) {
    const edit = target?.emphasis?.edit
    if (!edit || !steps) return
    void update(() => onSource(edit(operation, accent, beat))).then(ok => {
      if (ok) choose({ hit, beat: operation === '追加' ? steps.length : beat })
    })
  }
  const presets = <select aria-label="动画效果" value={accent} disabled={locked}
    onChange={e => choose({ hit, beat, accent: e.currentTarget.value as Accent })}>
    {keys.map(k => <option key={k}>{k}</option>)}
  </select>
  return <section className="glx-behavior" aria-label="互动与动画" data-mode={mode}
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
        {!target.issue && <small className="glx-behavior-scope">原件{sharedCount && sharedCount > 1
          ? ' · 修改会同步到 ' + sharedCount + ' 处放置' : ''}</small>}
        {target.fixed && <label className="glx-action-target">单击跳转到{destination('单击跳转到', target.fixed.pageId,
          id => onSource(target.fixed!.write(id)))}</label>}
        {(target.add || target.emphasis) && <div className="glx-motion-tools">
        <div className="glx-motion-row"><strong>单击动画</strong>
          {getFrame && (target.add || steps) && <button type="button" title="仅预演动画，不执行跳转"
            disabled={busy || disabled} onPointerDown={e => e.preventDefault()} onClick={preview}>
            <Play />试一次</button>}
        </div>
        {target.add && <div className="glx-motion-row">{presets}<button type="button" disabled={busy || disabled}
          onClick={() => void update(() => onSource(target.add!(accent))).then(ok => {
            if (ok) choose(undefined)
          })}><Sparkles />添加{accent}</button></div>}
        {target.emphasis && <>
          {grouped && <div className="glx-motion-steps" aria-label="动画顺序">
            {steps.map((group, i) => <button type="button" key={i} aria-pressed={beat === i} disabled={locked}
              onClick={() => choose({ hit, beat: i })}>{i + 1} · {group.join(' + ')}</button>)}
          </div>}
          <div className="glx-behavior-motion">
            <Sparkles />{title}
            {duration ? <label><input type="text" role="spinbutton" inputMode="decimal" aria-label={grouped ? '动画总时长（秒）' : title + '时长（秒）'}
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
            {target.emphasis.remove && <button type="button" aria-label={grouped ? '移除整组动画' : '移除' + title}
              title={grouped ? '移除整组动画' : '移除' + title} disabled={locked}
              onClick={() => void update(() => onSource(target.emphasis!.remove!())).then(ok => {
                if (ok) choose(undefined)
              })}><X /></button>}
          </div>
          {steps && target.emphasis.edit && <>
            <label>新效果{presets}</label>
            <div className="glx-motion-row">
              <button type="button" title="换掉选中段的全部效果" disabled={locked || steps[beat].join() === accent}
                onClick={() => editMotion('替换')}>替换</button>
              <button type="button" title="与选中段同时播放" disabled={locked || steps[beat].includes(accent)}
                onClick={() => editMotion('叠加')}>叠加</button>
              <button type="button" title="接在最后一段之后播放" disabled={locked}
                onClick={() => editMotion('追加')}>追加</button>
            </div>
          </>}
          <small>{target.fixed?.pageId || target.outlet ? '动画完成后跳转 · ' : ''}下次触发生效</small>
        </>}
        </div>}
      </>}
      {exits.length > 0 && <div className="glx-behavior-exits">
        <small>互动出口 · 仅当前放置</small>
        {exits.map(id => {
          const edge = outlets?.find(item => item.id === id)
          return <label key={id}><span title={id}>{id}</span>
            {destination(`出口 ${id} 跳转到`, edge?.pageId ?? '', value => onOutlet?.(id, value), !onOutlet,
              target?.outlet === id || !target && exits.length === 1)}
            {edge?.cameraId && <small>镜头 · {edge.cameraId}</small>}
          </label>
        })}
      </div>}
      {error && <small role="alert">{error}</small>}
    </>}
  </section>
}
