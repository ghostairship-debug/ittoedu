import { DismissibleError } from '../ui/DismissibleError'
import { useCallback, useImperativeHandle, useMemo, useReducer, useRef, useState, type Ref } from 'react'
import { ChevronDown, Code2, MousePointerClick, Play, Sparkles, X } from 'lucide-react'
import type { EditorHit } from './glxSourceEditing'
import { glxBehaviorAt, glxBehaviorOutlets } from './glxBehavior'
import { accents, previewMotion, sequenceConflict, type Accent, type AccentEdit } from './glxBehaviorMotion'
import { GlxBehaviorBrush } from './glxBehaviorBrush'
import { GlxBehaviorEntry } from './glxBehaviorEntry'
import { GlxGestureEditor, type GlxGestureHandle, type GlxGestureOptions } from './GlxGestureEditor'
import { GlxMotionTimeline, type GlxMotionTimelineHandle } from './GlxMotionTimeline'
import { commitMotion, type MotionWorkspace } from './glxMotionApply'
import { useGlxAiFocus } from './useGlxAiFocus'
import { readGlxGestures } from '../../shared/html/v2/glxGesture'
import { useBehaviorTiming } from './glxBehaviorTiming'
import { decimal } from './useGlxInspectorDrafts'
import './glxBehavior.css'

export interface GlxBehaviorHandle { flush(): Promise<boolean> }
type OutletOptions = { cameraId?: string; stateId?: string; back?: boolean; disabled?: boolean }
type Props = {
  ref?: Ref<GlxBehaviorHandle>
  onDirtyChange?(dirty: boolean): void
  source: string
  motionFiles?: MotionWorkspace
  hit?: EditorHit
  pages: readonly { id: string; title: string }[]
  pageId: string
  mode?: 'action' | 'animation'
  getFrame?(): HTMLIFrameElement | null | undefined
  gestures?: GlxGestureOptions
  outlets?: readonly ({ id: string; pageId?: string } & OutletOptions)[]
  sharedCount?: number
  onSource(source: string): void | Promise<void>
  onOutlet?(id: string, pageId: string, options?: OutletOptions): void | Promise<void>
  onCode?(): void
  disabled?: boolean
}

export function GlxBehaviorEditor({
  source, motionFiles, hit, pages, pageId, mode, getFrame, outlets, gestures, sharedCount, onSource, onOutlet, onCode, disabled, ref, onDirtyChange,
}: Props) {
  const [open, setOpen] = useState(false)
  const [folded, setFolded] = useState<EditorHit>()
  const [choice, choose] = useState<{ hit?: EditorHit; accent?: Accent; beat?: number }>()
  const [error, setError] = useState('')
  const pageGesture = gestures?.fromFlow && hit?.path.at(-1)?.name === 'body'
  const selected = useMemo<ReturnType<typeof glxBehaviorAt>>(() => {
    if (pageGesture && readGlxGestures(source).some(rule => rule.selector === 'body')) return { label: '整个页面' }
    return hit && glxBehaviorAt(source, hit, motionFiles)
  }, [source, hit, pageGesture, motionFiles?.path, motionFiles?.files])
  const exits = useMemo(() => glxBehaviorOutlets(source), [source])
  const gesture = useRef<GlxGestureHandle>(null)
  const timeline = useRef<GlxMotionTimelineHandle>(null)
  const child = useRef({ gesture: false, timeline: false })
  const [, redraw] = useReducer(n => n + 1, 0)
  const editing = child.current.gesture || child.current.timeline
  const { draft, busy, pending, composing, text, update, flush, field } = useBehaviorTiming(
    { source, revision: motionFiles?.revision, hit, target: selected }, selected?.emphasis?.duration?.seconds,
    base => base.source === source && base.revision === motionFiles?.revision && base.hit === hit,
    value => commitMotion(selected!.emphasis!.duration!.write(value), source, onSource, motionFiles),
    setError, value => onDirtyChange?.(value || editing))
  const target = draft.current?.context.target ?? selected
  const duration = target?.emphasis?.duration
  const unavailable = !!disabled || busy || !!draft.current
  const locked = unavailable || editing
  const markDirty = useCallback((key: 'gesture' | 'timeline', value: boolean) => {
    if (child.current[key] === value) return
    child.current[key] = value
    onDirtyChange?.(!!draft.current || child.current.timeline || child.current.gesture)
    redraw()
  }, [onDirtyChange])
  const gestureDirty = useCallback((value: boolean) => markDirty('gesture', value), [markDirty])
  const timelineDirty = useCallback((value: boolean) => markDirty('timeline', value), [markDirty])
  useImperativeHandle(ref, () => ({ flush: () => {
    if (pending.current || draft.current) return flush()
    if (child.current.gesture) return gesture.current?.flush() ?? Promise.resolve(false)
    if (child.current.timeline) return timeline.current?.flush() ?? Promise.resolve(false)
    return Promise.resolve(true)
  } }))
  const show = !!draft.current || editing || (target ? folded !== hit : open)
  const steps = target?.emphasis?.steps
  useGlxAiFocus(show && mode && target && (target.emphasis || target.fixed?.pageId || target.outlet) ? {
    kind: mode === 'action' ? 'trigger' : 'motion', source: target.label, pageId, triggerLabel: '单击',
    action: steps?.map(row => row.join(' + ')).join(' → ') ?? target.emphasis?.name,
    to: target.fixed?.pageId || outlets?.find(o => o.id === target.outlet)?.pageId, issue: target.issue,
  } : undefined)
  if (!target && !exits.length) return null
  const destination = (label: string, current: string, change: (id: string) => void | Promise<void>, unavailable = false,
    primary = true, allowBack = false) =>
    <select aria-label={label} value={current} disabled={locked || unavailable}
      size={mode === 'action' && primary ? Math.min(5, Math.max(2, pages.length)) : undefined}
      onChange={e => { const id = e.currentTarget.value; void update(() => change(id)) }}>
      <option value="">{current ? '解除跳转' : '选择目标页'}</option>
      {allowBack && <option value="=back">返回实际来处</option>}
      {current && current !== '=back' && !pages.some(page => page.id === current) && <option value={current}>目标已移除</option>}
      {pages.map((page, index) => (page.id !== pageId || current === page.id) &&
        <option key={page.id} value={page.id}>{index + 1} · {page.title}</option>)}
    </select>
  const preset = choice?.hit === hit ? choice : undefined
  const beat = Math.min(preset?.beat ?? 0, (steps?.length ?? 1) - 1)
  const keys = Object.keys(accents) as Accent[]
  const accent = preset?.accent ?? keys.find(k => !steps?.[beat]?.includes(k)) ?? '强调'
  const grouped = steps && (steps.length > 1 || steps[0].length > 1)
  const title = grouped ? '总时长' : steps?.[0][0] ?? '强调'
  const conflict = (operation: AccentEdit) => steps && sequenceConflict(steps, operation, accent, beat)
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
  type GestureEdit = { source: string; hit?: EditorHit }
  function applyGesture(create: () => GestureEdit | Promise<GestureEdit>) {
    return update(async () => {
      const next = await create()
      if (next.source !== source) await onSource(next.source)
      if (next.hit) gestures?.onRelocate?.(next.hit)
      choose(undefined)
    })
  }
  const presets = <select aria-label="动画效果" value={accent} disabled={locked}
    onChange={e => choose({ hit, beat, accent: e.currentTarget.value as Accent })}>
    {keys.map(k => <option key={k} value={k}>{k === '淡入' ? '入场 · 淡入' : k === '淡出' ? '退场 · 淡出' : k}</option>)}
  </select>
  return <section className="glx-behavior" aria-label="互动与动画" data-mode={mode} data-from-flow={gestures?.fromFlow || undefined}
    onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    {!target && <button type="button" aria-label="互动出口" aria-expanded={show} onClick={() => setOpen(!open)}>
      <MousePointerClick />互动出口 · {exits.length}<ChevronDown /></button>}
    {target && !show && <button type="button" aria-expanded={false} onClick={() => setFolded(undefined)}>
      <MousePointerClick />互动与动画<ChevronDown /></button>}
    {show && <>
      {target && <>
        <header><MousePointerClick /><strong title={target.label}>{target.label}</strong>
          {onCode && <button type="button" aria-label="查看互动源码" title="查看互动源码" disabled={locked} onClick={onCode}><Code2 /></button>}
          <button type="button" aria-label="收起互动与动画" title="收起" disabled={locked} onClick={() => setFolded(hit)}><ChevronDown /></button>
        </header>
        {target.issue && <small>{target.issue}</small>}
        {!target.issue && <small className="glx-behavior-scope">原件{sharedCount && sharedCount > 1
          ? ' · 修改会同步到 ' + sharedCount + ' 处放置' : ''}</small>}
        {target.fixed && <label className="glx-action-target">单击跳转到{destination('单击跳转到', target.fixed.pageId,
          id => onSource(target.fixed!.write(id)))}</label>}
        {!pageGesture && <div className="glx-motion-tools">
        {(target.add || target.emphasis) && <>
        <div className="glx-motion-row"><strong>单击动画</strong>
          {getFrame && (target.add || steps) && <button type="button" title="仅预演动画，不执行跳转"
            disabled={busy || disabled || editing} onPointerDown={e => e.preventDefault()} onClick={preview}>
            <Play />试一次</button>}
        </div>
        {target.add && <div className="glx-motion-row">{presets}<button type="button" disabled={locked}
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
            {duration ? <label>{field(grouped ? '动画总时长（秒）' : title + '时长（秒）', disabled || editing)} 秒</label> : <small>时长由源码控制</small>}
            {target.emphasis.remove && <button type="button" aria-label={grouped ? '移除整组动画' : '移除' + title}
              title={grouped ? '移除整组动画' : '移除' + title} disabled={locked}
              onClick={() => void update(() => onSource(target.emphasis!.remove!())).then(ok => {
                if (ok) choose(undefined)
              })}><X /></button>}
          </div>
          {duration && duration.shared > 1 && <small>共用效果 · 调整时长仅改此处，时间轴可选择全部。</small>}
          {steps && target.emphasis.edit && <>
            <label>新效果{presets}</label>
            <div className="glx-motion-row">
              <button type="button" title={conflict('替换') ?? '换掉选中段的全部效果'} disabled={locked || !!conflict('替换') || steps[beat].join() === accent}
                onClick={() => editMotion('替换')}>替换</button>
              <button type="button" title={conflict('叠加') ?? '与选中段同时播放'} disabled={locked || !!conflict('叠加')}
                onClick={() => editMotion('叠加')}>叠加</button>
              <button type="button" title={conflict('追加') ?? '接在最后一段之后播放'} disabled={locked || !!conflict('追加')}
                onClick={() => editMotion('追加')}>追加</button>
            </div>
          </>}
          <small>{steps?.at(-1)?.includes('淡出') ? '退场后隐藏 · ' : ''}{target.fixed?.pageId || target.outlet ? '动画完成后跳转 · ' : ''}下次触发生效</small>
        </>}
        </>}
        {hit && <>
          <GlxBehaviorEntry source={source} hit={hit} disabled={locked} getFrame={getFrame} onError={setError}
            onPick={gestures?.onPick} onApply={applyGesture}/>
          <GlxBehaviorBrush source={source} hit={hit} target={target} disabled={locked} discover={mode === 'animation'} motionFiles={motionFiles}
            getFrame={getFrame} onPick={gestures?.onPick} onApply={applyGesture} />
          <GlxMotionTimeline ref={timeline} source={source} hit={hit} pageId={pageId} getFrame={getFrame} motionFiles={motionFiles}
            disabled={unavailable || child.current.gesture} onDirtyChange={timelineDirty} onSource={onSource} onError={setError}
            onRelocate={gestures?.onRelocate}/>
        </>}
        </div>}
        {hit && <GlxGestureEditor {...gestures} ref={gesture} source={source} hit={hit} pages={pages} pageId={pageId}
          disabled={unavailable || child.current.timeline} getFrame={getFrame} onSource={onSource} onCode={onCode} onDirtyChange={gestureDirty}/>}
      </>}
      {exits.length > 0 && <div className="glx-behavior-exits">
        <small>互动出口 · 仅当前放置</small>
        {exits.map(id => {
          const edge = outlets?.find(item => item.id === id)
          const cameras = gestures?.cameras?.filter(camera => camera.pageId === edge?.pageId)
          const states = gestures?.states?.filter(state => state.pageId === edge?.pageId)
          return <div key={id}>
            <label><span title={id}>{id}</span>
              {destination(`出口 ${id} 跳转到`, edge?.back ? '=back' : edge?.pageId ?? '', value => {
                if (value === '=back') return onOutlet?.(id, '', { back: true, disabled: edge?.disabled })
                return edge?.disabled && value ? onOutlet?.(id, value, { disabled: true }) : onOutlet?.(id, value)
              }, !onOutlet, target?.outlet === id || !target && exits.length === 1, true)}
            </label>
            {edge && <>
              {edge.pageId && !!states?.length && <label>状态<select aria-label={`出口 ${id} 到达状态`} value={edge.stateId ?? ''}
                disabled={locked || !onOutlet} onChange={e => {
                  const stateId = e.currentTarget.value || undefined
                  void update(() => onOutlet?.(id, edge.pageId!, { stateId, disabled: edge.disabled }))
                }}>
                <option value="">按页面设置</option>
                {states.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></label>}
              {edge.pageId && cameras?.length ? <label>镜头<select aria-label={`出口 ${id} 到达镜头`} value={edge.cameraId ?? ''}
                disabled={locked || !onOutlet} onChange={e => {
                  const cameraId = e.currentTarget.value || undefined
                  void update(() => onOutlet?.(id, edge.pageId!, { cameraId, disabled: edge.disabled }))
                }}>
                <option value="">全页</option>
                {cameras.map(c => <option key={c.id} value={c.id}>{c.name ?? c.title ?? c.id}</option>)}
              </select></label> : edge.cameraId && <small>镜头 · {edge.cameraId}</small>}
              <label className="glx-behavior-toggle"><input type="checkbox" checked={!edge.disabled}
                aria-label={`启用出口 ${id}`} disabled={locked || !onOutlet} onChange={e => {
                  const disabled = !e.currentTarget.checked
                  void update(() => onOutlet?.(id, edge.pageId ?? '', { back: edge.back, cameraId: edge.cameraId, stateId: edge.stateId, disabled }))
                }}/>启用出口</label>
            </>}
          </div>
        })}
      </div>}
      {error && duration && (!decimal.test(text) || Number(text) < 0)
        ? <small role="alert">{error}</small>
        : <DismissibleError message={error} onDismiss={() => setError('')} />}
    </>}
  </section>
}
