import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Brush, Check, Redo2, Scan, Sparkles, SquareDashed, Undo2, X } from 'lucide-react'
import type { ExecutionDocumentReference } from '../../../shared/workbench/executionDesktop'
import { visualRegionSchema, type VisualRegion } from '../../../shared/workbench/visualRegion'
import type { RegionFrame } from './captureRegionFrame'
import { cropRegion, rectangle, regionMask, selectionBounds, type Mark, type Point } from './regionGeometry'
import { MediaRegionAi, openMediaRegion } from './MediaRegionAi'
import './visualRegion.css'

type AddRegion = (bytes: Uint8Array, region: VisualRegion) => void
export function VisualRegionButton({ documents, disabled, add, report, allowMediaEdit = false }: {
  documents: readonly ExecutionDocumentReference[]
  disabled: boolean
  allowMediaEdit?: boolean
  add: AddRegion
  report(message: string): void
}) {
  const [frame, setFrame] = useState<RegionFrame>()
  const [loading, setLoading] = useState(false)
  const token = useRef(0), button = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => () => { ++token.current }, [])
  const open = async () => {
    const ticket = ++token.current
    setLoading(true)
    try {
      const { captureRegionFrame } = await import('./captureRegionFrame')
      if (ticket !== token.current) return
      const next = await captureRegionFrame(documents)
      if (ticket === token.current) setFrame(next)
    } catch (error) {
      if (ticket === token.current) report(error instanceof Error ? error.message : '读取选区画面失败。')
    } finally { if (ticket === token.current) setLoading(false) }
  }
  const close = () => { setFrame(undefined); button.current?.focus() }
  return <>
    <button ref={button} type="button" className="visual-region-trigger" disabled={disabled || loading}
      title={allowMediaEdit ? '框选画面或自由涂抹，引用画面或修改图片、PDF 选区' : '框选画面或自由涂抹，引用到本条消息'} aria-label="框选画面" aria-haspopup="dialog" aria-busy={loading}
      onClick={() => void open()}><Scan size={16} /></button>
    {frame && createPortal(<RegionPicker frame={frame} close={close} disabled={disabled} allowMediaEdit={allowMediaEdit}
      add={(bytes, region) => { add(bytes, region); setFrame(undefined) }} />, document.body)}
  </>
}

function MarkView({ mark }: { mark: Mark }) {
  if (mark.mode === 'rectangle') return <rect {...rectangle(mark.start, mark.end)} />
  return mark.points.length === 1 ? <circle cx={mark.points[0].x} cy={mark.points[0].y} r={mark.size / 2} />
    : <polyline points={mark.points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke="currentColor"
      strokeWidth={mark.size} strokeLinecap="round" strokeLinejoin="round" />
}

export function RegionPicker({ frame, close, add, disabled, allowMediaEdit = false }: {
  frame: RegionFrame; close(): void; add: AddRegion; disabled: boolean; allowMediaEdit?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null), gesture = useRef<{ pointer: number; mark: Mark } | null>(null)
  const [mode, setMode] = useState<Mark['mode']>('rectangle'), [size, setSize] = useState(44)
  const [marks, setMarks] = useState<Mark[]>([]), [redo, setRedo] = useState<Mark[]>([])
  const [pending, setPending] = useState<Mark>(), [cursor, setCursor] = useState<Point>()
  const [saving, setSaving] = useState(false), [error, setError] = useState('')
  const [edit, setEdit] = useState<ReturnType<typeof openMediaRegion>>()
  const page = allowMediaEdit ? frame.anchors.find(anchor => anchor.media) : undefined
  const live = useRef(false), addRef = useRef(add), disabledRef = useRef(disabled)
  addRef.current = add; disabledRef.current = disabled
  const { width, height } = frame.bounds, viewport = { width, height }
  const crop = selectionBounds(marks, viewport)
  useLayoutEffect(() => {
    const node = dialog.current!
    live.current = true
    node.showModal()
    return () => { live.current = false; node.close() }
  }, [])
  const cancelStroke = () => { gesture.current = null; setPending(undefined); setCursor(undefined) }
  const undo = () => {
    if (gesture.current) return cancelStroke()
    if (marks.length) { setRedo([...redo, marks[marks.length - 1]]); setMarks(marks.slice(0, -1)) }
  }
  const restore = () => {
    if (!gesture.current && redo.length) { setMarks([...marks, redo[redo.length - 1]]); setRedo(redo.slice(0, -1)) }
  }
  const modify = () => {
    if (!page?.media || !crop || disabled || saving || gesture.current) return
    setError('')
    try { setEdit(openMediaRegion(page.media, regionMask(marks, crop).mask, page.visible, page.bounds)) }
    catch (failure) { setError((failure as Error).message) }
  }
  const submit = async () => {
    if (!crop || disabled || saving || gesture.current) return
    setSaving(true); setError('')
    try {
      const [{ bytes, mask }, { resolveRegionTargets }] = await Promise.all([
        cropRegion(frame.image, viewport, marks, crop), import('./regionTargets'),
      ])
      const targets = await resolveRegionTargets(frame.anchors, frame.bounds, mask)
      if (!live.current) return
      if (disabledRef.current) throw new Error('助手忙碌中，请稍后再添加。')
      const region = visualRegionSchema.parse({ ...frame.location, capturedAt: frame.capturedAt,
        mode: marks.every(mark => mark.mode === marks[0].mode) ? marks[0].mode : 'mixed', viewport, crop, ...targets })
      addRef.current(bytes, region)
    } catch (failure) {
      if (live.current) setError(failure instanceof Error ? failure.message : '选区未能加入消息，请重试。')
    } finally { if (live.current) setSaving(false) }
  }
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (edit || event.isComposing) return
      const key = event.key.toLowerCase()
      if (key === 'escape') { event.preventDefault(); event.stopPropagation(); if (gesture.current) cancelStroke(); else close() }
      if ((event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y')) {
        event.preventDefault(); event.stopPropagation()
        if (!saving) { if (key === 'y' || event.shiftKey) restore(); else undo() }
      }
    }
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  })
  const position = (event: Pick<PointerEvent, 'clientX' | 'clientY'>, box: DOMRect) => {
    return { x: Math.max(0, Math.min(width, (event.clientX - box.left) * width / box.width)),
      y: Math.max(0, Math.min(height, (event.clientY - box.top) * height / box.height)) }
  }
  const start = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (saving || gesture.current || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const point = position(event, event.currentTarget.getBoundingClientRect())
    const mark: Mark = mode === 'rectangle' ? { mode, start: point, end: point } : { mode, size, points: [point] }
    gesture.current = { pointer: event.pointerId, mark }
    setPending(mark); setError('')
  }
  const move = (event: ReactPointerEvent<SVGSVGElement>, finish = false) => {
    const current = gesture.current, box = event.currentTarget.getBoundingClientRect(), point = position(event, box)
    if (mode === 'brush') setCursor(point)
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
    cancelStroke()
    if (mark.mode === 'rectangle' && (Math.abs(mark.end.x - mark.start.x) < 2 || Math.abs(mark.end.y - mark.start.y) < 2)) {
      setError('拖动鼠标画出矩形，或切换到涂抹。'); return
    }
    setMarks([...marks, mark]); setRedo([])
  }
  const markViews = [...marks, ...(pending ? [pending] : [])].map((mark, index) => <MarkView key={index} mark={mark} />)
  return <dialog ref={dialog} className="visual-region-dialog" style={{ width: `min(${width + 26}px, calc((100dvh - 172px) * ${width / height} + 26px))` }} aria-label="框选画面" onCancel={e => { e.preventDefault(); close() }}
    onKeyDown={event => event.stopPropagation()}>
    <div className="visual-region-tools">
      <div className="visual-region-modes" role="group" aria-label="选区方式">
        <button type="button" disabled={saving} aria-pressed={mode === 'rectangle'} onClick={() => setMode('rectangle')}><SquareDashed size={15} />矩形框选</button>
        <button type="button" disabled={saving} aria-pressed={mode === 'brush'} onClick={() => setMode('brush')}><Brush size={15} />自由涂抹</button>
      </div>
      {mode === 'brush' && <label>笔宽<input type="range" aria-label="笔宽" min={6} max={160} step={2} disabled={saving}
        value={size} onChange={event => setSize(Number(event.target.value))} /><output>{size}</output></label>}
      <div className="visual-region-commands">
        <button type="button" aria-label="撤销上一笔" title="撤销 (Ctrl+Z)" disabled={!marks.length || saving} onClick={undo}><Undo2 size={16} /></button>
        <button type="button" aria-label="重做上一笔" title="重做 (Ctrl+Shift+Z)" disabled={!redo.length || saving} onClick={restore}><Redo2 size={16} /></button>
      </div>
    </div>
    <div className="visual-region-stage" style={{ width: `min(${width}px, 100%, calc((100dvh - 172px) * ${width / height}))`, aspectRatio: `${width} / ${height}` }}>
      <img src={frame.image.src} alt="当前文档画面" draggable={false} />
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-label="在画面上拖动选择区域"
        onPointerDown={start} onPointerMove={e => move(e)} onPointerUp={e => move(e, true)} onPointerLeave={() => setCursor(undefined)}
        onLostPointerCapture={event => { if (gesture.current?.pointer === event.pointerId) cancelStroke() }}
        onPointerCancel={cancelStroke}>
        <defs><mask id="visual-region-cutout">
          <rect width={width} height={height} fill="white" />
          <g fill="black" color="black">{markViews}</g>
        </mask></defs>
        {!!markViews.length && <>
          <rect width={width} height={height} fill="#081a23" opacity=".52" mask="url(#visual-region-cutout)" />
          <g fill="currentColor" opacity=".19">{markViews}</g>
          {[...marks, ...(pending ? [pending] : [])].map((mark, i) => mark.mode === 'rectangle' &&
            <rect key={i} {...rectangle(mark.start, mark.end)} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" />)}
        </>}
        {mode === 'brush' && cursor && <circle cx={cursor.x} cy={cursor.y} r={size / 2} fill="#fff3" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
      </svg>
    </div>
    <div className="visual-region-footer">
      {error ? <span role="alert">{error}</span> : <span role="status">{crop ? `${marks.length} 笔 · ${crop.width} × ${crop.height} · ${page ? '加入消息仅供参考' : '仅附所选像素和定位线索'}` : '可多次框选或涂抹，按 Esc 取消'}</span>}
      <button type="button" onClick={close}><X size={15} />取消</button>
      {page && <button type="button" className="visual-region-edit" disabled={!crop || !!pending || disabled || saving}
        onClick={modify}><Sparkles size={15} />AI 修改选区</button>}
      <button type="button" className="visual-region-confirm" disabled={!crop || !!pending || disabled || saving} onClick={() => void submit()}>
        <Check size={15} />{saving ? '处理中…' : '加入消息'}</button>
    </div>
    {edit && <MediaRegionAi edit={edit} disabled={disabled || !allowMediaEdit} close={applied => {
      if (applied) close()
      else setEdit(undefined)
    }} />}
  </dialog>
}
