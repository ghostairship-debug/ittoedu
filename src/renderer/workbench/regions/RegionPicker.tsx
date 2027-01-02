import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Brush, Check, Eraser, Redo2, Sparkles, SquareDashed, Undo2, X } from 'lucide-react'
import { moveSummary, visualRegionSchema, type VisualRegion } from '../../../shared/workbench/visualRegion'
import { DismissibleError } from '../../ui/DismissibleError'
import type { RegionFrame } from './captureRegionFrame'
import { cropRegion, paintedBounds, rectangle, regionMask, type Box, type Mark, type Point } from './regionGeometry'
import { MediaRegionAi, openMediaRegion } from './MediaRegionAi'

export type RegionTool = Mark['mode']
type Captured = { bytes: Uint8Array; region: VisualRegion; frames?: { seconds: number; bytes: Uint8Array }[] }
export type RegionCapture = { id: string; result: Promise<Captured>; delivery: 'image' | 'location'; capturingFrame?: boolean; replayId?: string }
export interface RegionCallbacks {
  disabled: boolean
  allowMediaEdit?: boolean
  add?(bytes: Uint8Array, region: VisualRegion): void
  onCapture?(request: RegionCapture): void
  onFinish?(): void
}
interface Props extends RegionCallbacks {
  frame: RegionFrame
  close(): void
  updateId?: string
  delivery?: RegionCapture['delivery']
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

export async function collectRegion(frame: RegionFrame, marks: Mark[], crop: Box, id: string, moveTarget?: VisualRegion['moveTarget']): Promise<Captured> {
  const { width, height } = frame.bounds, viewport = { width, height }
  const [{ bytes, mask }, { resolveRegionTargets }] = await Promise.all([
    cropRegion(frame.image, viewport, marks, crop), import('./regionTargets'),
  ])
  const targets = await resolveRegionTargets(frame.anchors, frame.bounds, mask)
  const paint = marks.filter(item => item.mode !== 'brush' || !item.erase)
  const trial = frame.trial
  const region = visualRegionSchema.parse({ ...frame.location, capturedAt: frame.capturedAt, id,
    ...(trial && { trialSeconds: trial.seconds,
      comparison: { source: 'trial', start: trial.start, end: trial.end, frames: [] } }),
    mode: paint.every(mark => mark.mode === paint[0].mode) ? paint[0].mode : 'mixed', viewport, crop, moveTarget, ...targets })
  const frames = trial && await Promise.all(trial.frames.map(async ({ dataUrl, seconds }) => {
    const image = new Image()
    image.src = dataUrl
    await image.decode()
    return { seconds, bytes: (await cropRegion(image, viewport, marks, crop)).bytes }
  }))
  return { bytes, region, frames }
}

export function RegionPicker({ frame, close, add, disabled, allowMediaEdit = false, updateId,
  delivery = 'image', tool, onTool, onCapture, onFinish }: Props) {
  const maskId = useId()
  const gesture = useRef<{ pointer: number; mark: Mark } | { pointer: number; offset: Point; prior: VisualRegion['moveTarget'] } | null>(null)
  const [target, setTarget] = useState<VisualRegion['moveTarget']>()
  const [localTool, setLocalTool] = useState<RegionTool>('rectangle'), [size, setSize] = useState(44)
  const [erase, setErase] = useState(false)
  const mode = tool ?? localTool
  const [marks, setMarks] = useState<Mark[]>([]), [redo, setRedo] = useState<Mark[]>([])
  const [crop, setCrop] = useState<Box>(), [error, setError] = useState('')
  const actions = useRef<HTMLDivElement>(null)
  const [pending, setPending] = useState<Mark>(), [cursor, setCursor] = useState<Point>()
  const [edit, setEdit] = useState<ReturnType<typeof openMediaRegion>>()
  const page = allowMediaEdit ? frame.anchors.find(anchor => anchor.media) : undefined
  const [continued, setContinued] = useState(false)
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
  function apply(next: Mark[], future: Mark[]) {
    setTarget(undefined)
    setMarks(next)
    setRedo(future)
    setError('')
    try {
      setCrop(paintedBounds(next, { width, height }))
    } catch (reason) {
      setCrop(undefined)
      setError((reason as Error).message)
    }
  }
  function finishStroke() { gesture.current = null; setPending(undefined) }
  function cancelStroke() {
    if (gesture.current && 'prior' in gesture.current) setTarget(gesture.current.prior)
    finishStroke()
    setCursor(undefined)
  }
  function cancel() {
    if (gesture.current) return cancelStroke()
    close()
    if (continued) onFinish?.()
  }
  function undo() {
    if (gesture.current) return cancelStroke()
    if (target) return setTarget(undefined)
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
  async function confirm(keepSelecting = false, moveTarget = target) {
    if (gesture.current || !crop || disabled) return
    // Strokes belong to this picker until confirmed. Cancelling a retake keeps the previous screenshot intact.
    const id = !continued && updateId ? updateId : crypto.randomUUID()
    if (onCapture) {
      const result = Promise.resolve().then(() => collectRegion(frame, marks, crop, id, moveTarget))
      onCapture({ id, delivery, result })
    } else if (add) {
      try {
        const { bytes, region } = await collectRegion(frame, marks, crop, id, moveTarget)
        if (!live.current) return
        add(bytes, region)
      } catch (failure) { if (live.current) setError((failure as Error).message); return }
    }
    if (keepSelecting) {
      setContinued(true)
      apply([], [])
      setErase(false)
    } else {
      close()
      onFinish?.()
    }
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
  const movable = crop && !erase && mode === 'rectangle' && delivery === 'image' &&
    marks.length === 1 && marks[0].mode === 'rectangle' && !page
  function start(event: ReactPointerEvent<SVGSVGElement>) {
    if (disabled || gesture.current || event.button !== 0 || erase && !crop) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const point = position(event, event.currentTarget.getBoundingClientRect())
    if (movable && crop) {
      const origin = target ?? crop
      if (point.x >= origin.x && point.x <= origin.x + crop.width &&
          point.y >= origin.y && point.y <= origin.y + crop.height) {
        gesture.current = { pointer: event.pointerId, prior: target, offset: { x: point.x - origin.x, y: point.y - origin.y } }
        return
      }
    }
    const mark: Mark = mode === 'rectangle' && !erase ? { mode, start: point, end: point }
      : { mode: 'brush', size, points: [point], erase }
    gesture.current = { pointer: event.pointerId, mark }
    setPending(mark); setError('')
  }
  function move(event: ReactPointerEvent<SVGSVGElement>, finish = false) {
    const current = gesture.current, box = event.currentTarget.getBoundingClientRect(), point = position(event, box)
    if (mode === 'brush' || erase) setCursor(point)
    if (!current || event.pointerId !== current.pointer) return
    if ('offset' in current) {
      if (!crop || disabled) return cancelStroke()
      const x = Math.max(0, Math.min(width - crop.width, Math.round(point.x - current.offset.x)))
      const y = Math.max(0, Math.min(height - crop.height, Math.round(point.y - current.offset.y)))
      const nextTarget = x === crop.x && y === crop.y ? undefined : { x, y, dx: x - crop.x, dy: y - crop.y }
      setTarget(nextTarget)
      if (finish) {
        finishStroke()
        if (nextTarget) void confirm(false, nextTarget)
      }
      return
    }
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
    if (mark.mode === 'rectangle' && (Math.abs(mark.end.x - mark.start.x) < 2 || Math.abs(mark.end.y - mark.start.y) < 2)) return
    apply([...marks, mark], [])
  }
  const narrow = width < 500
  const controlsY = y >= 50 ? -45 : 6
  useLayoutEffect(() => {
    // Keep the actions near the selection, including on narrow image and PDF panels.
    const bar = actions.current
    if (!bar || !crop) return
    bar.style.left = Math.max(4, Math.min(width - 4, crop.x + crop.width) - bar.offsetWidth) + 'px'
    const below = crop.y + crop.height + 5
    bar.style.top = (below + bar.offsetHeight <= height ? below : Math.max(5, crop.y - bar.offsetHeight - 5)) + 'px'
  }, [crop, width, height, !!pending, !!page, !!target])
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
        {crop && !pending && <>
          {target && <line className="visual-region-vector" x1={crop.x + crop.width / 2} y1={crop.y + crop.height / 2}
            x2={target.x + crop.width / 2} y2={target.y + crop.height / 2}/>}
          {(movable || target) && <rect className="visual-region-target" {...crop} x={target?.x ?? crop.x} y={target?.y ?? crop.y}
            data-moved={!!target} style={{ cursor: movable ? 'move' : undefined }} />}
        </>}
        {pending?.mode === 'rectangle' && <rect {...rectangle(pending.start, pending.end)} fill="none" stroke="currentColor"
          strokeWidth={2} vectorEffect="non-scaling-stroke" />}
        {(mode === 'brush' || erase) && cursor &&
          <circle cx={cursor.x} cy={cursor.y} r={size / 2} fill="#fff3" stroke={erase ? '#ff7a6e' : 'currentColor'} strokeWidth={1.5} />}
      </svg>
    </div>
    <div className="visual-region-tools" role="toolbar" aria-label="选区方式" style={{ top: controlsY }}>
      {frame.trial && <button type="button" onClick={close}>返回回看</button>}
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
      {continued && !crop ? <button type="button" title="结束连续选区" onClick={cancel}><Check size={16}/>返回输入框</button>
        : <button type="button" aria-label="取消" title="取消本次选区 (Esc)" onClick={cancel}><X size={16}/></button>}
    </div>
    {!pending && crop && <div ref={actions} className="visual-region-actions">
      <button type="button" className="visual-region-confirm" disabled={disabled} onClick={() => void confirm()}>
        <Check size={14}/>{delivery === 'location' ? '引用位置' : !continued && updateId ? '更新截图' : '引用截图'}</button>
      {target && <button type="button" disabled={disabled} onClick={() => setTarget(undefined)}>重置目标</button>}
      {onCapture && <button type="button" disabled={disabled} onClick={() => void confirm(true)}>引用并继续</button>}
      {page && <button type="button" className="visual-region-edit" disabled={disabled} onClick={modify}><Sparkles size={14}/>AI 修改选区</button>}
    </div>}
    {error ? <DismissibleError className="visual-region-hint" message={error} onDismiss={() => setError('')} /> :
      <div className="visual-region-hint" role="status">
        {delivery === 'location' && '仅文字定位，不含截图 · '}
        {frame.anchors.some(anchor => anchor.candidate.kind === 'html') && '画面已定格，网页可能仍在运行 · '}
        {target ? moveSummary(target) : movable ? '拖动框内可指定目标位置' : crop ? `${marks.length} 笔 · ${crop.width} × ${crop.height}` : continued ? '继续选择下一处，或返回输入框' : '拖动选择，Esc 取消'}
      </div>}
    {edit && <MediaRegionAi edit={edit} disabled={disabled || !allowMediaEdit} close={applied => {
      if (applied) close()
      else setEdit(undefined)
    }} />}
  </section>
}
