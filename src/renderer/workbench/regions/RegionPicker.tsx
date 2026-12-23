import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Brush, Check, Eraser, Pin, Redo2, Sparkles, SquareDashed, Undo2, X } from 'lucide-react'
import { visualRegionSchema, type VisualRegion } from '../../../shared/workbench/visualRegion'
import type { RegionFrame } from './captureRegionFrame'
import { cropRegion, paintedBounds, rectangle, regionMask, type Box, type Mark, type Point } from './regionGeometry'
import { MediaRegionAi, openMediaRegion } from './MediaRegionAi'

export type RegionTool = Mark['mode']
type Captured = { bytes: Uint8Array; region: VisualRegion }
export type RegionCapture = { id: string; result: Promise<Captured>; delivery: 'image' | 'location' }
export interface RegionCallbacks {
  disabled: boolean
  allowMediaEdit?: boolean
  add?(bytes: Uint8Array, region: VisualRegion): void
  onCapture?(request: RegionCapture): void
  onPin?(id: string): void
  onRemove?(id: string): void
  pinnedIds?: readonly string[]
}
interface Props extends RegionCallbacks {
  frame: RegionFrame
  close(): void
  updateId?: string
  delivery?: RegionCapture['delivery']
  imageUnverified?: boolean
  tool?: RegionTool
  onTool?(tool: RegionTool): void
}

function MarkView({ mark }: { mark: Mark }) {
  if (mark.mode === 'rectangle') return <rect {...rectangle(mark.start, mark.end)} fill="black" />
  const color = mark.erase ? 'white' : 'black'
  return mark.points.length === 1 ? <circle cx={mark.points[0].x} cy={mark.points[0].y} r={mark.size / 2} fill={color} />
    : <polyline points={mark.points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke={color}
      strokeWidth={mark.size} strokeLinecap="round" strokeLinejoin="round" />
}

async function collectRegion(frame: RegionFrame, marks: Mark[], crop: Box, id: string): Promise<Captured> {
  const { width, height } = frame.bounds, viewport = { width, height }
  const [{ bytes, mask }, { resolveRegionTargets }] = await Promise.all([
    cropRegion(frame.image, viewport, marks, crop), import('./regionTargets'),
  ])
  const targets = await resolveRegionTargets(frame.anchors, frame.bounds, mask)
  const paint = marks.filter(item => item.mode !== 'brush' || !item.erase)
  const region = visualRegionSchema.parse({ ...frame.location, capturedAt: frame.capturedAt, id,
    mode: paint.every(mark => mark.mode === paint[0].mode) ? paint[0].mode : 'mixed', viewport, crop, ...targets })
  return { bytes, region }
}

export function RegionPicker({ frame, close, add, disabled, allowMediaEdit = false, updateId,
  delivery = 'image', imageUnverified, tool, onTool, onCapture, onRemove, onPin, pinnedIds }: Props) {
  const maskId = useId()
  const gesture = useRef<{ pointer: number; mark: Mark } | null>(null)
  const [localTool, setLocalTool] = useState<RegionTool>('rectangle'), [size, setSize] = useState(44)
  const [erase, setErase] = useState(false)
  const mode = tool ?? localTool
  const [marks, setMarks] = useState<Mark[]>([]), [redo, setRedo] = useState<Mark[]>([])
  const [crop, setCrop] = useState<Box>(), [error, setError] = useState('')
  const actions = useRef<HTMLDivElement>(null)
  const [pending, setPending] = useState<Mark>(), [cursor, setCursor] = useState<Point>()
  const [edit, setEdit] = useState<ReturnType<typeof openMediaRegion>>()
  const page = allowMediaEdit ? frame.anchors.find(anchor => anchor.media) : undefined
  const active = useRef<string | undefined>(undefined), updating = useRef(updateId)
  const live = useRef(false)
  const { width, height, x, y } = frame.bounds
  useLayoutEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  function choose(next: RegionTool) {
    setErase(false)
    setLocalTool(next)
    onTool?.(next)
  }
  function clearUnpinned() {
    if (active.current && active.current !== updating.current) onRemove?.(active.current)
    active.current = undefined
  }
  function apply(next: Mark[], future: Mark[]) {
    setMarks(next)
    setRedo(future)
    setError('')
    try {
      const box = paintedBounds(next, { width, height })
      setCrop(box)
      if (!box) { clearUnpinned(); return }
      if (!onCapture) return
      const id = active.current ?? updating.current ?? crypto.randomUUID()
      active.current = id
      // Hand the draft its placeholder before collecting pixels or probing any child frames.
      const result = Promise.resolve().then(() => collectRegion(frame, next, box, id))
      onCapture({ id, delivery, result })
    } catch (reason) {
      setError((reason as Error).message)
    }
  }
  function finishStroke() { gesture.current = null; setPending(undefined) }
  function cancelStroke() { finishStroke(); setCursor(undefined) }
  function cancel() {
    if (gesture.current) return cancelStroke()
    clearUnpinned()
    close()
  }
  function undo() {
    if (gesture.current) return cancelStroke()
    if (marks.length) apply(marks.slice(0, -1), [...redo, marks[marks.length - 1]])
  }
  function restore() {
    if (!gesture.current && redo.length) apply([...marks, redo[redo.length - 1]], redo.slice(0, -1))
  }
  function modify() {
    if (!page?.media || !crop || disabled || gesture.current) return
    setError('')
    try { setEdit(openMediaRegion(page.media, regionMask(marks, crop).mask, page.visible, page.bounds)) }
    catch (failure) { setError((failure as Error).message) }
  }
  function nextRegion() {
    active.current = undefined
    updating.current = undefined
    apply([], [])
    setErase(false)
  }
  function pin() {
    if (!active.current || !onPin || gesture.current) return
    onPin(active.current)
    nextRegion()
  }
  useLayoutEffect(() => {
    if (active.current && active.current !== updating.current && pinnedIds?.includes(active.current)) nextRegion()
  }, [pinnedIds])
  async function done() {
    if (gesture.current) return
    if (!onCapture && add && crop) {
      try {
        const { bytes, region } = await collectRegion(frame, marks, crop, crypto.randomUUID())
        if (!live.current) return
        add(bytes, region)
      } catch (failure) { if (live.current) setError((failure as Error).message); return }
    }
    close()
  }
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (edit || event.isComposing) return
      const key = event.key.toLowerCase()
      if (key === 'escape') { event.preventDefault(); event.stopPropagation(); cancel(); return }
      if (event.target instanceof Element && event.target.closest('textarea,input,[contenteditable=true]')) return
      if ((event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y') && !disabled) {
        event.preventDefault(); event.stopPropagation()
        if (key === 'y' || event.shiftKey) restore()
        else undo()
      }
    }
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  })
  const position = (event: Pick<PointerEvent, 'clientX' | 'clientY'>, box: DOMRect) => {
    return { x: Math.max(0, Math.min(width, (event.clientX - box.left) * width / box.width)),
      y: Math.max(0, Math.min(height, (event.clientY - box.top) * height / box.height)) }
  }
  function start(event: ReactPointerEvent<SVGSVGElement>) {
    if (disabled || gesture.current || event.button !== 0 || erase && !crop) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const point = position(event, event.currentTarget.getBoundingClientRect())
    const mark: Mark = mode === 'rectangle' && !erase ? { mode, start: point, end: point }
      : { mode: 'brush', size, points: [point], erase }
    gesture.current = { pointer: event.pointerId, mark }
    setPending(mark); setError('')
  }
  function move(event: ReactPointerEvent<SVGSVGElement>, finish = false) {
    const current = gesture.current, box = event.currentTarget.getBoundingClientRect(), point = position(event, box)
    if (mode === 'brush' || erase) setCursor(point)
    if (!current || event.pointerId !== current.pointer) return
    const mark = current.mark
    if (mark.mode === 'rectangle') mark.end = point
    else {
      const append = (sample: Point) => {
        const last = mark.points[mark.points.length - 1]
        if (Math.hypot(last.x - sample.x, last.y - sample.y) >= 1) mark.points.push(sample)
      }
      for (const sample of event.nativeEvent.getCoalescedEvents?.() ?? []) append(position(sample, box))
      append(point)
    }
    if (!finish) { setPending({ ...mark }); return }
    finishStroke()
    if (disabled) return
    if (mark.mode === 'rectangle' && (Math.abs(mark.end.x - mark.start.x) < 2 || Math.abs(mark.end.y - mark.start.y) < 2)) {
      setError('拖动鼠标画出矩形，或切换到涂抹。'); return
    }
    apply([...marks, mark], [])
  }
  const narrow = width < 500
  const controlsY = y >= 50 ? -45 : 6
  useLayoutEffect(() => {
    // The original image/PDF action can share the row with the pin.
    const bar = actions.current
    if (bar && crop) bar.style.left = Math.max(4, Math.min(width - 4, crop.x + crop.width) - bar.offsetWidth) + 'px'
  }, [crop, width, !!pending, !!page, !!onPin])
  const pinY = crop ? crop.y + crop.height + 44 <= height ? crop.y + crop.height + 5 : Math.max(5, crop.y - 42) : 0
  return <section role="dialog" className="visual-region-dialog" style={{ left: x, top: y, width, height }}
    aria-label="AI 选区" onKeyDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <div className="visual-region-stage">
      <img src={frame.image.src} alt="当前文档画面" draggable={false} />
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-label="在画面上拖动选择区域"
        onPointerDown={start} onPointerMove={e => move(e)} onPointerUp={e => move(e, true)} onPointerLeave={() => setCursor(undefined)}
        onLostPointerCapture={event => { if (gesture.current?.pointer === event.pointerId) cancelStroke() }}
        onPointerCancel={cancelStroke}>
        <defs><mask id={maskId}>
          <rect width={width} height={height} fill="white" />
          {[...marks, ...(pending ? [pending] : [])].map((mark, index) => <MarkView key={index} mark={mark} />)}
        </mask></defs>
        {(!!marks.length || pending) && <rect width={width} height={height} fill="#081a23" opacity=".56" mask={`url(#${maskId})`} />}
        {pending?.mode === 'rectangle' && <rect {...rectangle(pending.start, pending.end)} fill="none" stroke="currentColor"
          strokeWidth={2} vectorEffect="non-scaling-stroke" />}
        {(mode === 'brush' || erase) && cursor &&
          <circle cx={cursor.x} cy={cursor.y} r={size / 2} fill="#fff3" stroke={erase ? '#ff7a6e' : 'currentColor'} strokeWidth={1.5} />}
      </svg>
    </div>
    <div className="visual-region-tools" role="toolbar" aria-label="选区方式" style={{ top: controlsY }}>
      <button type="button" aria-pressed={!erase && mode === 'rectangle'} title="自由框选" aria-label="自由框选"
        onClick={() => choose('rectangle')}><SquareDashed size={16} />{!narrow && '自由框选'}</button>
      <button type="button" aria-pressed={!erase && mode === 'brush'} title="自由涂抹" aria-label="自由涂抹"
        onClick={() => choose('brush')}><Brush size={16} /><span className={narrow ? 'visual-region-hidden' : undefined}>自由涂抹</span></button>
      <button type="button" aria-pressed={erase} aria-label="擦除" title="擦除" disabled={!crop && !erase}
        onClick={() => setErase(!erase)}><Eraser size={16}/></button>
      {(mode === 'brush' || erase) && <label title="笔宽"><input type="range" aria-label="笔宽" min={6} max={160} step={2}
        value={size} onChange={event => setSize(Number(event.target.value))} /><output>{size}</output></label>}
      <button type="button" aria-label="撤销上一笔" title="撤销上一笔" disabled={!marks.length || disabled} onClick={undo}><Undo2 size={16} /></button>
      <button type="button" aria-label="重做上一笔" title="重做上一笔" disabled={!redo.length || disabled} onClick={restore}><Redo2 size={16} /></button>
      <button type="button" aria-label="取消" title="取消本次选区 (Esc)" onClick={cancel}><X size={16}/></button>
      <button type="button" aria-label="完成选区" title="收起工具并保留选区" disabled={!!pending} onClick={() => void done()}>
        <Check size={16}/>{!narrow && (onCapture ? '完成' : '加入消息')}</button>
    </div>
    {!pending && crop && (onPin || page) && <div ref={actions} className="visual-region-actions" style={{ top: pinY }}>
      {onPin && <button type="button" className="visual-region-confirm" title="本条保留，继续选下一处" onClick={pin}>
        <Pin size={14}/>固定引用</button>}
      {page && <button type="button" className="visual-region-edit" disabled={disabled} onClick={modify}><Sparkles size={14}/>AI 修改选区</button>}
    </div>}
    <div className="visual-region-hint">
      {error ? <span role="alert">{error}</span> : <span role="status">
        {delivery === 'location' ? '仅文字定位，不含截图' : imageUnverified ? '收图能力待确认' : '取自此刻画面'}
        {crop ? ` · ${marks.length} 笔 · ${crop.width} × ${crop.height}` : ' · 拖动选区，Esc 退出'}
      </span>}
    </div>
    {edit && <MediaRegionAi edit={edit} disabled={disabled || !allowMediaEdit} close={applied => {
      if (applied) { clearUnpinned(); close() }
      else setEdit(undefined)
    }} />}
  </section>
}
