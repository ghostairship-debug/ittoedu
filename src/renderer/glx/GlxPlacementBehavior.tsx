import { DismissibleError } from '../ui/DismissibleError'
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { Crosshair, MousePointerClick, Play, Sparkles, X } from 'lucide-react'
import { blocksForPage, canDropPlacement, type ProjectData } from '../../core/v2/guolingProject'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { isGlxImage } from '../../shared/workbench/glxImageDisplay'
import { emphasizePlacement } from '../../shared/workbench/glxPlacementAction'
import { pickGesturePage } from './glxGesturePick'
import { useGlxAiFocus } from './useGlxAiFocus'
import { useBehaviorTiming } from './glxBehaviorTiming'
import type { GlxBehaviorHandle } from './GlxBehaviorEditor'
import './glxBehavior.css'
import './glxGestureEditor.css'

type Block = ProjectData['canvas']['blocks'][number]
type Action = NonNullable<Block['onClick']>
type Trigger = NonNullable<Action['trigger']> | 'click'
const labels: Record<Trigger, string> = {
  click: '单击', dblclick: '双击', 'swipe-left': '向左滑动', 'swipe-right': '向右滑动',
  'swipe-up': '向上滑动', 'swipe-down': '向下滑动', drop: '拖入目标',
}
export type BehaviorMode = 'action' | 'animation'

function pickDropBlock(holder: HTMLElement | undefined, accept: (id: string) => void) {
  const viewport = holder?.closest<HTMLElement>('.glx-surface-viewport')
  if (!viewport) throw new Error('请从本页放置列表中选择落点。')
  const control = new AbortController()
  viewport.classList.add('glx-picking-gesture')
  viewport.addEventListener('pointerdown', event => {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (event.button !== 0) return
    const block = event.target instanceof Element && event.target.closest<HTMLElement>('.glx-surface-block')
    accept(block && block.dataset.blockId || '')
  }, { capture: true, signal: control.signal })
  return () => { control.abort(); viewport.classList.remove('glx-picking-gesture') }
}

/** Only controls the placement. Never writes an extra handler into the referenced file. */
export function GlxPlacementBehavior({ block, project, pageId, mode, onClose, getElement, commit, ref, onDirtyChange }: {
  block: Block; project: ProjectData; mode: BehaviorMode; pageId: string
  ref?: Ref<GlxBehaviorHandle>; onDirtyChange?(dirty: boolean): void
  onClose(): void; getElement(): HTMLElement | undefined
  commit(action: Block['onClick'] | null): Promise<void>
}) {
  const [issue, warn] = useState('')
  const preview = useRef<Animation | undefined>(undefined)
  const picker = useRef<(() => void) | undefined>(undefined)
  const [picking, mark] = useState<'page' | 'block'>()
  const [choice, choose] = useState<Pick<Action, 'trigger' | 'dropBlockId'>>()
  const action = block.onClick
  const mime = fileResourceMime(block.path)
  const controls = mime.startsWith('audio/') ? 54 : mime.startsWith('video/') ? 60 : 0
  const image = isGlxImage(block.path)
  const targets = image ? blocksForPage(project, pageId).filter(b => canDropPlacement(project, block, b)) : []
  const drop = (id?: string) => targets.find(t => t.id === id)
  const active = choice ?? action
  const trigger = active?.trigger ?? 'click'
  const missingDrop = trigger === 'drop' && !drop(active?.dropBlockId)
  const seconds = action?.emphasis?.seconds
  const time = useBehaviorTiming({ id: block.id, path: block.path, seconds }, seconds,
    base => base.id === block.id && base.path === block.path && base.seconds === seconds,
    value => commit({ ...action, emphasis: { seconds: value } }), warn, onDirtyChange)
  useImperativeHandle(ref, () => ({ flush: () => time.flush() }))
  const duration = time.draft.current?.context.seconds ?? seconds
  const value = Math.max(0, Number.isFinite(+time.text) ? +time.text : duration ?? 0)
  const max = Math.max(3, Math.ceil((duration ?? 0) * 1.25))
  const locked = time.busy || !!time.draft.current
  const blocked = locked || missingDrop
  const cameras = project.canvas.cameras.filter(c => c.pageId === action?.pageId)
  const states = project.canvas.states.filter(s => s.pageId === action?.pageId)
  const target = project.deck.pages.find(p => p.id === action?.pageId)
  const landing = drop(action?.dropBlockId)
  const origin = action?.trigger === 'drop' ? '拖入 ' + (landing?.name ?? landing?.path ?? '未选目标') : labels[action?.trigger ?? 'click']
  const description = [seconds === undefined ? '' : '强调 ' + seconds + ' 秒', action?.back ? '返回来处' : target?.title,
    states.find(s => s.id === action?.stateId)?.name, cameras.find(c => c.id === action?.cameraId)?.name].filter(Boolean).join(' → ')
  useGlxAiFocus(action ? {
    kind: mode === 'animation' ? 'motion' : 'trigger', source: block.name ?? block.path, pageId,
    blockId: block.id, path: block.path, to: action.pageId, cameraId: action.cameraId,
    triggerLabel: origin, action: description, back: action.back, disabled: action.disabled,
  } : undefined)

  function stopPick() {
    picker.current?.()
    picker.current = undefined
    mark(undefined)
  }
  useEffect(() => {
    stopPick()
    return () => { picker.current?.(); preview.current?.cancel() }
  }, [block, pageId])
  useEffect(() => {
    if (!picking) return
    const cancel = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); stopPick() }
    }
    window.addEventListener('keydown', cancel, true)
    return () => window.removeEventListener('keydown', cancel, true)
  }, [picking])
  function write(next: Action) {
    stopPick()
    void time.update(() => commit(next.pageId || next.back || next.emphasis ? next : null)).then(ok => {
      if (ok) choose(undefined)
    })
  }
  function setTrigger(kind: Trigger, id?: string) {
    stopPick()
    warn('')
    const trigger = kind === 'click' ? undefined : kind
    const dropBlockId = kind === 'drop' ? id : undefined
    // Until a destination/effect and (for a drop) a landing are chosen the
    // trigger is just a menu choice. Don't replace a working action yet.
    if (!action || kind === 'drop' && !id) { choose({ trigger, dropBlockId }); return }
    const next = { ...action }
    delete next.trigger
    delete next.dropBlockId
    if (trigger) next.trigger = trigger
    if (dropBlockId) next.dropBlockId = dropBlockId
    write(next)
  }
  function aim(value: string) {
    write({ ...action, ...choice, pageId: value === '=back' ? undefined : value || undefined,
      back: value === '=back' || undefined, cameraId: value === action?.pageId ? action.cameraId : undefined,
      stateId: value === action?.pageId ? action.stateId : undefined })
  }
  function pick(kind: 'page' | 'block') {
    stopPick()
    warn('')
    if (picking === kind) return
    try {
      picker.current = kind === 'page' ? pickGesturePage(getElement(), aim) : pickDropBlock(getElement(), id => {
        if (!drop(id)) return warn('请选择列表中可作为落点的另一件放置。')
        setTrigger('drop', id)
      })
      mark(kind)
    } catch (error) { warn((error as Error).message) }
  }
  const movement = duration !== undefined ? <>
    <label>强调时长{time.field('强调时长（秒）', missingDrop)} 秒</label>
    {mode === 'animation' && <div className="glx-placement-track" role="group" aria-label="强调时间轴">
      <span>0</span><input type="range" aria-label="拖动调整强调时长" min={0} max={max} step={.01}
        value={Math.min(max, value)} disabled={time.busy || missingDrop} aria-valuetext={value + ' 秒'}
        onChange={e => time.typeSeconds(e.currentTarget.value)}
        onPointerUp={() => void time.flush()} onKeyUp={() => void time.flush()} onBlur={() => void time.flush()}
        onPointerCancel={() => time.typeSeconds(String(duration))}/><span>{max} 秒</span>
    </div>}
    <div className="glx-behavior-motion">
      <button type="button" disabled={time.busy} onPointerDown={e => e.preventDefault()} onClick={() => {
        const node = getElement()
        if (!node) return warn('请先在画布找回此对象。')
        preview.current?.cancel()
        preview.current = emphasizePlacement(node, value)
        warn(preview.current ? '' : '当前设置下无过渡动画。')
      }}><Play />试一次</button>
      <button type="button" disabled={blocked} onClick={() => write({ ...action, emphasis: undefined })}>移除强调</button>
    </div>
  </> : <button type="button" disabled={blocked} onClick={() => write({ ...action, ...choice, emphasis: { seconds: .4 } })}>
    <Sparkles />{action?.pageId || action?.back ? '在跳转前加上强调' : labels[trigger] + '时强调'}</button>
  return <section className="glx-behavior glx-placement-behavior" aria-label="放置互动与动画">
    <header><MousePointerClick /><strong>{block.name ?? block.path}</strong>
      <button type="button" aria-label="关闭放置互动" disabled={time.busy} onClick={() => void time.flush().then(ok => { if (ok) onClose() })}><X /></button></header>
    <small>{block.global ? '全局放置 · 所有适用页同步' : '仅当前放置'} · 保留原件</small>
    {action && <small className="glx-placement-summary">{action.disabled && '已停用 · '}{origin} → {description}</small>}
    {image && <label>触发方式<select aria-label="放置触发方式" value={trigger} disabled={locked}
      onChange={e => setTrigger(e.currentTarget.value as Trigger)}>
      {Object.entries(labels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select></label>}
    {trigger === 'drop' && <>
      <label>落点<select aria-label="拖入落点" value={active?.dropBlockId ?? ''} disabled={locked || !targets.length}
        onChange={e => setTrigger('drop', e.currentTarget.value)}>
        <option disabled value="">选择另一件放置</option>
        {targets.map(b => <option key={b.id} value={b.id}>{b.name ?? b.path} · {b.id}</option>)}
      </select>
      <button type="button" aria-label="点选拖入落点" title="在画布点选拖入落点" aria-pressed={picking === 'block'}
        disabled={locked || !targets.length} onClick={() => pick('block')}><Crosshair/></button></label>
      {missingDrop && <small>{targets.length ? '选好落点后应用，当前动作暂时保留。' : block.global ?
        '需要覆盖相同页面范围的另一件全局放置。' : '请先在本页添加另一件放置。'}</small>}
    </>}
    {picking && <div className="glx-gestures" data-picking={picking === 'block' || undefined}>
      <div className="glx-g-pick" role="status">
        {issue || (picking === 'block' ? '点选画布上的落点' : '在页带点选目标页')}
        <button type="button" onClick={() => { stopPick(); warn('') }}>取消</button>
      </div>
    </div>}
    {choice && !action && !missingDrop && <small>选定目标或加上强调后生效。</small>}
    {mode === 'animation' && movement}
    <label>{seconds === undefined ? '跳转到' : '强调后跳转'}
      <select aria-label={labels[trigger] + '放置跳转到'} value={action?.back ? '=back' : action?.pageId ?? ''} disabled={blocked}
        onChange={e => aim(e.currentTarget.value)}>
        <option value="">{action?.pageId || action?.back ? '解除跳转' : '选择页面'}</option>
        <option value="=back">返回实际来处</option>
        {project.deck.pages.map((p, index) => <option key={p.id} value={p.id}>{index + 1} · {p.title}</option>)}
      </select>
      <button type="button" aria-label="点选目标页" title="在页带点选目标页" aria-pressed={picking === 'page'}
        disabled={blocked} onClick={() => pick('page')}><Crosshair/></button>
    </label>
    {!!states.length && <label>到达状态
      <select value={action?.stateId ?? ''} disabled={blocked} onChange={e => write({ ...action,
        stateId: e.currentTarget.value || undefined, cameraId: undefined })}>
        <option value="">按页面设置</option>
        {states.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </label>}
    {!!cameras.length && <label>到达镜头
      <select value={action?.cameraId ?? ''} disabled={blocked} onChange={e => write({ ...action, stateId: undefined, cameraId: e.currentTarget.value || undefined })}>
        <option value="">全页</option>
        {cameras.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </label>}
    {action && <label className="glx-behavior-toggle"><input type="checkbox" checked={!action.disabled} disabled={blocked}
      onChange={e => write({ ...action, disabled: !e.currentTarget.checked })}/>启用{labels[action.trigger ?? 'click']}动作</label>}
    {mode === 'action' && movement}
    {controls > 0 && <small>{block.frame.h <= controls
      ? `播放器占满可点击区。请将对象高度调至 ${controls} 像素以上，或改用其他触发对象。`
      : `底部 ${controls} 像素留给播放器。请单击上方区域触发。`}</small>}
    {!picking && <DismissibleError message={issue} onDismiss={() => warn('')} />}
  </section>
}
