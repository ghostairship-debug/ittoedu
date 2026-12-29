import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Columns2, Undo2, X } from 'lucide-react'
import { pictureLayerSvg, type PictureLayer, type PictureLayers } from '../../../shared/html/pictureLayers'
import type { MediaFileOperation } from '../../../shared/workbench/mediaFiles'
import { FitRow } from '../../ui/FitRow'
import { DismissibleError } from '../../ui/DismissibleError'
import { paintedBounds, rectangle, type Mark, type Point } from '../../workbench/regions/regionGeometry'
import { useDocumentCanvas } from '../DocumentCanvas'
import { HtmlPixelTools } from '../media/HtmlPixelTools'
import { picturePixels, pictureSnapshot, raster, sourceKind, strokeLayer, textBounds, type Expansion } from '../media/pictureDrawing'
import { LayerControls, pictureMaskTool, PictureLayerList, pictureTools, type PictureTool } from './HtmlPictureCanvasControls'
import './HtmlPictureCanvas.css'

export interface HtmlPictureCanvasHandle {
  size?: { width: number; height: number }
  snapshot(options?: { baseOnly?: boolean }): Promise<{ image: Uint8Array; mask?: Uint8Array; width: number; height: number }>
}
export interface HtmlPictureCanvasProps {
  src: string
  originalSrc?: string
  layers?: PictureLayers
  disabled?: boolean
  onLayers(layers: PictureLayers): void
  onImage(image: { name: string; mimeType: string; bytes: Uint8Array }, layers: PictureLayers, expansion?: Expansion): Promise<void>
  onMask?(hasMask: boolean, version: number): void
  onSelection?(id: string | undefined): void
  onError?(message: string): void
}

type Gesture = {
  id: number; tool: PictureTool; start: Point; points: Point[]
  layer?: PictureLayer; corner?: string
}
const clamp = (v: number, max = 1) => Math.max(0, Math.min(max, v))
const corners = ['nw', 'ne', 'sw', 'se']

function layerDrag({ start, layer, corner }: Gesture, end: Point, board: PictureLayers) {
  if (!layer) return
  const dx = (end.x - start.x) / board.width, dy = (end.y - start.y) / board.height
  const { x, y, width, height } = layer
  if (!corner) return { ...layer, x: clamp(x + dx, 1 - width), y: clamp(y + dy, 1 - height) }
  const left = corner.includes('w'), top = corner.includes('n')
  let w = Math.max(1 / board.width, Math.min(left ? x + width : 1 - x, width + (left ? -dx : dx)))
  let h = Math.max(1 / board.height, Math.min(top ? y + height : 1 - y, height + (top ? -dy : dy)))
  if (layer.kind === 'text') {
    const ratio = Math.min(Math.abs(dx) > Math.abs(dy) ? w / width : h / height,
      (left ? x + width : 1 - x) / width, (top ? y + height : 1 - y) / height)
    w = width * ratio; h = height * ratio
  }
  return { ...layer, x: left ? x + width - w : x, y: top ? y + height - h : y, width: w, height: h,
    ...(layer.kind === 'text' && { fontSize: (layer.fontSize ?? .055) * h / height }) }
}

/** The selection is independent of the artwork. White adds pixels and black
 * removes them in the same order as the native mask used for editing. */
function MaskPreview({ marks, board }: { marks: Mark[]; board: PictureLayers }) {
  const id = useId()
  if (!marks.length) return null
  return <g pointerEvents="none">
    <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width={board.width} height={board.height}>
      {marks.map((m, i) => {
        if (m.mode === 'rectangle') return <rect key={i} {...rectangle(m.start, m.end)} fill="white" />
        const color = m.erase ? 'black' : 'white'
        return m.points.length === 1 ? <circle key={i} cx={m.points[0]!.x} cy={m.points[0]!.y} r={m.size / 2} fill={color} /> :
          <polyline key={i} points={m.points.map(p => p.x + ',' + p.y).join(' ')}
            stroke={color} strokeWidth={m.size} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      })}
    </mask>
    <rect width={board.width} height={board.height} mask={'url(#' + id + ')'} fill="#0a9ae5" opacity=".48" />
  </g>
}

/** The base, the editable SVG layers and a temporary selection are separate.
 * A preview never writes to the page. The host owns saved history. */
export const HtmlPictureCanvas = forwardRef<HtmlPictureCanvasHandle, HtmlPictureCanvasProps>(function HtmlPictureCanvas({
  src, originalSrc, layers, disabled = false, onLayers, onImage, onMask, onSelection, onError,
}, ref) {
  const base = useRef<HTMLImageElement>(null), stage = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ width: number; height: number }>()
  const [kind, setKind] = useState<Awaited<ReturnType<typeof sourceKind>>>()
  const board = { ...(size ?? layers ?? { width: 1, height: 1 }), items: layers?.items ?? [] }
  const [tool, setTool] = useState<PictureTool>('pick')
  const [selected, setSelected] = useState<string>()
  const [marks, setMarks] = useState<Mark[]>([])
  const maskRevision = useRef(0)
  const reportMask = useRef(onMask)
  const [maskDraft, setMaskDraft] = useState<Mark>()
  const [draft, setDraft] = useState<PictureLayer>()
  const [color, setColor] = useState('#e5484d')
  const [ink, setInk] = useState(4), [brush, setBrush] = useState(32)
  const [compare, setCompare] = useState(false)
  const [busy, setBusy] = useState(false), [issue, setIssue] = useState('')
  const gesture = useRef<Gesture | undefined>(undefined)
  const saved = useRef({ src, layers })
  const active = board.items.find(layer => layer.id === selected)
  const focus = draft ?? active
  const locked = disabled || busy || !size
  const canvas = useDocumentCanvas(size, tool === 'pan' || compare, locked)
  const maskTool = pictureMaskTool(tool)
  const error = (reason: unknown) => {
    const message = reason instanceof Error ? reason.message : String(reason)
    if (onError) onError(message); else setIssue(message)
  }
  function cancel() {
    gesture.current = undefined
    setMaskDraft(undefined); setDraft(undefined)
  }
  function choose(id?: string) {
    setSelected(id); setTool('pick')
  }
  function update(items: PictureLayer[]) {
    if (!locked) onLayers({ ...board, items })
  }
  function patch(layer: PictureLayer, change: Partial<PictureLayer>) {
    let next = { ...layer, ...change }
    if (layer.kind === 'text' && ('fontSize' in change || 'bold' in change || 'text' in change)) next = textBounds(next, board)
    update(board.items.map(item => item.id === layer.id ? next : item))
  }
  function remove() {
    if (!active || locked || compare) return
    update(board.items.filter(item => item.id !== active.id)); choose()
  }
  useLayoutEffect(() => {
    saved.current = { src, layers }
    cancel()
  }, [src, layers])
  useLayoutEffect(() => {
    let live = true
    setSize(undefined); setKind(undefined); setIssue(''); setMarks([]); setCompare(false)
    void sourceKind(src).then(value => { if (live) setKind(value) }).catch(() => { if (live) setKind('原图') })
    return () => { live = false }
  }, [src])
  useEffect(() => { onSelection?.(active?.id) }, [active?.id, onSelection])
  useLayoutEffect(() => { reportMask.current = onMask })
  useLayoutEffect(() => { reportMask.current?.(marks.length > 0, ++maskRevision.current) }, [marks])
  useImperativeHandle(ref, () => ({ size, async snapshot(options) {
    if (!size || !base.current || busy || gesture.current) throw new Error('请等待画布加载或当前编辑完成。')
    return pictureSnapshot(base.current, board, marks, options?.baseOnly)
  } }))
  async function pixels(operation: MediaFileOperation, local: boolean) {
    if (!base.current || locked || kind !== '位图' || compare) return
    const revision = saved.current
    setBusy(true); setIssue('')
    try {
      const result = await picturePixels(base.current, board, operation, local, marks)
      if (!base.current || saved.current !== revision) throw new Error('底图或标注已更改，请重新应用。')
      await onImage(result.image, result.board, result.expansion)
    } catch (reason) { error(reason) }
    finally { setBusy(false) }
  }
  function point(event: PointerEvent) {
    const box = stage.current!.getBoundingClientRect()
    return { x: clamp((event.clientX - box.left) / box.width) * board.width,
      y: clamp((event.clientY - box.top) / box.height) * board.height }
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (locked || event.button !== 0 || compare || tool === 'pan' || gesture.current) return
    const p = point(event)
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    if (tool === 'sample') {
      try {
        const ctx = raster({ width: 1, height: 1 })
        ctx.drawImage(base.current!, Math.min(board.width - 1, Math.floor(p.x)), Math.min(board.height - 1, Math.floor(p.y)), 1, 1, 0, 0, 1, 1)
        const sample = ctx.getImageData(0, 0, 1, 1).data
        setColor('#' + Array.from(sample.slice(0, 3), c => c.toString(16).padStart(2, '0')).join(''))
      } catch (reason) { error(reason) }
      return
    }
    const target = event.target as Element
    const corner = target.getAttribute('data-corner') ?? undefined
    let layer: PictureLayer | undefined
    if (tool === 'pick') {
      const id = corner ? selected : target.closest('[data-layer]')?.getAttribute('data-layer')
      layer = board.items.find(item => item.id === id)
      choose(layer?.id)
      if (!layer) return
    } else if (!pictureMaskTool(tool)) {
      layer = { id: crypto.randomUUID(), kind: tool as PictureLayer['kind'], x: p.x / board.width, y: p.y / board.height,
        width: 0, height: 0, color, opacity: 1, strokeWidth: ink / board.height }
      if (tool === 'text') {
        const text = textBounds({ ...layer, text: '标注文字', fontSize: .055, bold: true }, board)
        text.x = clamp(text.x, 1 - text.width); text.y = clamp(text.y, 1 - text.height)
        update([...board.items, text]); choose(text.id)
        return
      }
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = { id: event.pointerId, start: p, points: [p], layer, corner, tool }
    if (tool !== 'pick') track(event)
  }
  function track(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current
    if (!current || current.id !== event.pointerId) return
    if (locked || compare) { cancel(); return }
    const end = event.type === 'pointerup', p = point(event)
    const { points, start, tool, layer } = current
    const last = points[points.length - 1]!
    if (last.x !== p.x || last.y !== p.y) points.push(p)
    if (pictureMaskTool(tool)) {
      const mark: Mark = tool === 'region' ? { mode: 'rectangle', start, end: p } :
        { mode: 'brush', size: brush, points, erase: tool === 'erase' }
      if (!end) setMaskDraft(mark)
      else if (tool !== 'region' || Math.min(Math.abs(start.x - p.x), Math.abs(start.y - p.y)) >= 1) {
        const next = [...marks, mark]
        setMarks(tool === 'erase' && !paintedBounds(next, board) ? [] : next)
      }
    } else if (layer) {
      const item = tool === 'pick' ? layerDrag(current, p, board)! : strokeLayer(layer, tool === 'ink' ? points : [start, p], board)
      if (!end) setDraft(item)
      else if (points.length > 1 || tool === 'ink') {
        update(tool === 'pick' ? board.items.map(v => v.id === item.id ? item : v) : [...board.items, item])
        if (tool !== 'ink') choose(item.id)
      }
    }
    if (end) cancel()
  }
  const painted = draft ? [...board.items.filter(item => item.id !== draft.id), draft] : board.items
  return <section className="html-picture-canvas" aria-label="图片原件画布" aria-busy={busy}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.defaultPrevented || (event.target as Element).closest('input,textarea,select')) return
      if (event.key === 'Escape' && (gesture.current || compare || active || tool !== 'pick')) {
        event.stopPropagation(); event.preventDefault(); cancel(); setCompare(false); choose()
      } else if ((event.key === 'Backspace' || event.key === 'Delete') && active && !locked) {
        event.preventDefault(); event.stopPropagation(); remove()
      }
    }}>
    <FitRow className="document-toolbar html-picture-row" role="toolbar" aria-label="画布工具">
      {pictureTools.map(([id, name, Icon]) => <button key={id} type="button" aria-label={name} title={name}
        aria-pressed={tool === id} disabled={locked || compare || id === 'erase' && !marks.length} onClick={() => {
          cancel(); setTool(id); setSelected(undefined)
        }}><Icon size={16} />{(id === 'region' || id === 'brush' || id === 'ink') && name.replace('选区', '')}</button>)}
      <PictureLayerList board={board} selected={active?.id} change={update} choose={choose} disabled={locked || compare} />
    </FitRow>
    {kind === '位图' && <HtmlPixelTools width={board.width} height={board.height} hasMask={!!marks.length}
      sample={color} disabled={locked || compare} apply={(operation, local) => void pixels(operation, local)} />}
    {active && !compare ? <LayerControls layer={active} size={board.height} change={change => patch(active, change)}
      remove={remove} disabled={locked} /> : (maskTool || tool !== 'pick' && tool !== 'pan' || marks.length > 0) && !compare &&
      <FitRow className="document-toolbar html-picture-row" role="toolbar" aria-label="画布选项">
        {(tool === 'brush' || tool === 'erase') && <label>笔刷<input type="range" aria-label="笔刷大小" min={1} max={Math.max(80, board.height / 4)}
          value={brush} onChange={e => setBrush(Number(e.target.value))} />{brush} px</label>}
        {!maskTool && tool !== 'pick' && tool !== 'pan' && <>
          <input type="color" aria-label="绘制颜色" value={color} onChange={e => setColor(e.target.value)} />
          {tool === 'sample' ? <span>{color} · 点击底图取色</span> : tool === 'text' ? <span>点击图片添加文字</span> :
            <label>线宽<input type="range" min="1" max="80" value={ink} onChange={e => setInk(Number(e.target.value))} />{ink} px</label>}
        </>}
        {marks.length > 0 && <>
          <button type="button" onClick={() => setMarks(marks.slice(0, -1))}><Undo2 size={14} />撤回选区笔画</button>
          <button type="button" onClick={() => setMarks([])}><X size={14} />清除选区</button>
        </>}
        {tool === 'region' && !marks.length && <span>在图片上拖动，可重复框选多个区域</span>}
      </FitRow>}
    <div {...canvas.viewport} className="document-canvas">
      <div ref={stage} className="html-picture-stage" data-tool={compare ? 'compare' : tool} tabIndex={0}
        style={{ left: canvas.left, top: canvas.top, width: canvas.width * canvas.scale, height: canvas.height * canvas.scale }}
        onPointerDown={start} onPointerMove={track} onPointerUp={track} onLostPointerCapture={cancel} onPointerCancel={cancel}>
        <img ref={base} src={src} alt="图片底图" draggable={false}
          onLoad={e => setSize({ width: e.currentTarget.naturalWidth || layers?.width || 1, height: e.currentTarget.naturalHeight || layers?.height || 1 })}
          onError={() => error(new Error('无法解码图片，请检查当前图片来源。'))} />
        {compare && originalSrc && <img src={originalSrc} draggable={false} alt="对比原图" />}
        {size && !compare && <svg viewBox={'0 0 ' + board.width + ' ' + board.height} preserveAspectRatio="none" aria-label="可编辑标注图层">
          {painted.filter(layer => !layer.hidden).map(layer =>
            <g key={layer.id} data-layer={layer.id} pointerEvents={tool === 'pick' ? 'bounding-box' : 'none'}
              dangerouslySetInnerHTML={{ __html: pictureLayerSvg(layer, board.width, board.height) }} />)}
          <MaskPreview board={board} marks={maskDraft ? [...marks, maskDraft] : marks} />
        </svg>}
        {focus && !focus.hidden && !compare && <div className="html-picture-selection" data-layer={focus.id}
          style={{ left: focus.x * 100 + '%', top: focus.y * 100 + '%', width: focus.width * 100 + '%', height: focus.height * 100 + '%' }}>
          {tool === 'pick' && corners.map(corner => <span key={corner} data-corner={corner} />)}
        </div>}
      </div>
      {busy && <span role="status" className="html-picture-status">正在处理底图…</span>}
    </div>
    <FitRow className="document-toolbar html-picture-row" role="toolbar" aria-label="画布视图">
      <button type="button" title="显示原图，隐藏标注与选区" aria-pressed={compare}
        onClick={() => setCompare(!compare)} disabled={locked}><Columns2 size={14} />{compare ? '返回编辑' : '对比原图'}</button>
      {size && <small>{kind} · {board.width} × {board.height}{kind && kind !== '位图' ? ' · 可编辑标注' : ''}</small>}
      {canvas.controls}
    </FitRow>
    <DismissibleError message={issue} onDismiss={() => setIssue('')} />
  </section>
})
