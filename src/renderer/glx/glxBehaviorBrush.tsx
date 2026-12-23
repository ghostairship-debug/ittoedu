import { DismissibleError } from '../ui/DismissibleError'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Crosshair, Paintbrush, X } from 'lucide-react'
import { glxMotionTracks } from '../../shared/html/v2/glxMotion'
import type { MotionFiles } from '../../shared/html/v2/glxMotionTypes'
import type { glxBehaviorAt } from './glxBehavior'
import type { EditorHit } from './glxSourceEditing'
import { gestureView } from './glxGestureDraft'
import { applyBrush, motionTargets, type BrushReceipt, type MotionStart } from './glxMotionApply'
import type { GlxGestureOptions } from './GlxGestureEditor'

type Brush = { label: string; start?: MotionStart; copy(name: string): string }
// Keep the brush when switching pages, scoped to this open workspace only.
const brushes = new WeakMap<Element, Brush>()
const workspace = (node: HTMLElement) => node.closest('.glx-workspace') ?? node.ownerDocument.documentElement

type Props = {
  source: string
  motionFiles?: MotionFiles
  hit: EditorHit
  target: NonNullable<ReturnType<typeof glxBehaviorAt>>
  disabled: boolean
  discover: boolean
  getFrame?():HTMLIFrameElement | null | undefined
  onPick?: GlxGestureOptions['onPick']
  onApply(create: () => Promise<{ source: string; hit?: EditorHit }>): Promise<boolean>
}

export function GlxBehaviorBrush(props: Props) {
  const { source, hit, target, disabled, discover } = props
  const anchor = useRef<HTMLDivElement>(null)
  const [brush, setBrush] = useState<Brush>()
  const [track, setTrack] = useState('')
  useLayoutEffect(() => { setBrush(brushes.get(workspace(anchor.current!))) }, [])
  const choices = useMemo<(Brush & {id:string})[]>(() => {
    const preset = target.emphasis
    const items: (Brush & {id:string})[] = preset?.copy ? [{ id: preset.name, start: 'click',
      label: '单击 · ' + preset.steps!.map(row => row.join(' + ')).join(' → '), copy: preset.copy }] : []
    if (!discover) return items
    const path = target.path ?? hit.path
    const pick = path.length === hit.path.length ? hit : { path }
    try {
      for (const t of glxMotionTracks(source, pick, false, props.motionFiles)) if (t.copy && (!preset?.copy || t.name !== preset.name))
        items.push({ id: t.id, label: t.group + ' · ' + t.name, start: t.brushStart, copy: t.copy })
    } catch { /* The timeline reports malformed source when opened. */ }
    return items
  }, [discover, hit, source, target, props.motionFiles?.files, props.motionFiles?.path])
  const current = choices.find(c => c.id === track) ?? choices[0]
  const save = (value?: Brush) => {
    const root = workspace(anchor.current!)
    if (value) brushes.set(root, value)
    else brushes.delete(root)
    setBrush(value)
  }
  return <div ref={anchor} className="glx-behavior-brush">
    {choices.length > 1 && <select aria-label="选取动画刷来源" value={current.id} disabled={disabled}
      onChange={e => setTrack(e.currentTarget.value)}>
      {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
    </select>}
    {current && <button type="button" disabled={disabled} onClick={() => save({ label: target.label + ' · ' + current.label,
      start: current.start, copy: current.copy })}
      title="复制动画效果与节奏，保留目标自己的互动"><Paintbrush />复制动画</button>}
    {brush && <BrushTargets {...props} brush={brush} clear={() => save()} />}
  </div>
}

function BrushTargets({ source, hit, target, disabled, onApply, onPick, getFrame, brush, clear }:
  Props & { brush: Brush; clear(): void }) {
  const [start, setStart] = useState(brush.start)
  const [expanded, expand] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [picking, mark] = useState(false)
  const [issue, report] = useState('')
  const [receipt, show] = useState<{ source: string; rows: BrushReceipt[] }>()
  const rows = receipt?.source === source ? receipt.rows : []
  const applied = rows.filter(row => !row.issue).length
  const view = useMemo(() => expanded ? gestureView(source, hit) : undefined, [expanded, source, hit])
  const targets = useMemo(() => view ? motionTargets(view) : [], [view])
  useLayoutEffect(() => { setStart(brush.start); expand(false); show(undefined) }, [brush])
  useLayoutEffect(() => { setSelected([]); mark(false); report('') }, [source, hit, expanded])
  function toggle(key: string) {
    show(undefined)
    setSelected(before => before.includes(key) ? before.filter(k => k !== key) : [...before, key])
  }
  useLayoutEffect(() => {
    if (!picking || !onPick || !view || disabled) return
    const cancel = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); mark(false) }
    }
    try {
      const stop = onPick(item => {
        const key = view.keyFor(item)
        if (!key || !targets.some(t => t.key === key)) return report('请直接点选原件中的对象。')
        report('')
        toggle(key)
      }, getFrame?.())
      window.addEventListener('keydown', cancel, true)
      return () => { stop(); window.removeEventListener('keydown', cancel, true) }
    } catch (e) { report((e as Error).message); mark(false) }
  }, [picking, view, targets, disabled, getFrame, onPick])
  const apply = async (keys?: string[]) => {
    if (!start) return
    mark(false)
    show(undefined)
    let result: Awaited<ReturnType<typeof applyBrush>> | undefined
    const ok = await onApply(async () => {
      result = await applyBrush(source, hit, { start, copy: brush.copy }, keys, getFrame)
      return result
    })
    if (ok && result) show({ source: result.source, rows: result.receipt })
  }
  return <>
    <small title={brush.label}>动画刷 · {brush.label}</small>
    <label>新增时触发<select aria-label="动画刷触发" value={start ?? ''} disabled={disabled}
      onChange={e => setStart(e.currentTarget.value as MotionStart)}>
      <option disabled value="">选择触发方式</option><option value="enter">进入页面</option><option value="click">单击对象</option>
    </select></label>
    <div className="glx-motion-row">
      <button type="button" disabled={disabled || !start} onClick={() => apply()}
        title="只应用效果与节奏，保留目标自身的互动">{start === 'click' && target.emphasis ? '替换单击动画' : '应用动画刷'}</button>
      <button type="button" disabled={disabled} aria-expanded={expanded} onClick={() => expand(!expanded)}>批量应用</button>
      <button type="button" aria-label="清空动画刷" title="清空动画刷" disabled={disabled} onClick={clear}><X /></button>
    </div>
    {!!rows.length && <div className="glx-brush-receipt" role="status">
      <strong>已写入 {applied} 项 · 跳过 {rows.length - applied} 项</strong>
      {rows.map((row, i) => <div key={i}>{row.label} · {row.issue
        ? '跳过，' + row.issue + (row.alternative ? ' 可改选 ' + row.alternative : '')
        : row.inlineBlock ? '已写入，播放时使用行内块' : '已写入'}</div>)}
      {!!applied && <div>请在时间轴预演，或试运行检查实际触发。</div>}
    </div>}
    {expanded && <div className="glx-brush-batch" data-picking={picking || undefined}>
      <div className="glx-motion-row">
        {onPick && <button type="button" aria-pressed={picking} disabled={disabled} onClick={() => mark(!picking)}>
          <Crosshair/>{picking ? '完成点选' : '画布点选'}</button>}
        <button type="button" disabled={disabled || !start || !selected.length} onClick={() => apply(selected)}>
          应用到 {selected.length} 项</button>
      </div>
      <DismissibleError message={issue} onDismiss={() => report('')} />
      <div className="glx-brush-list" aria-label="批量应用目标">
        {targets.map(row => <label key={row.key}><input type="checkbox" checked={selected.includes(row.key)} disabled={disabled}
          onChange={() => toggle(row.key)}/><span>{row.label}</span></label>)}
      </div>
    </div>}
  </>
}
