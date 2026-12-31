import { forwardRef, useImperativeHandle, useRef, useState, type PointerEvent } from 'react'
import { ArrowUpRight, Eraser, Eye, Pencil, Undo2 } from 'lucide-react'
import { pictureLayerSvg, type PictureLayer } from '../../../shared/html/pictureLayers'
import { pictureSnapshot, strokeLayer } from '../../documentFiles/media/pictureDrawing'
import type { Point, Size } from '../regions/regionGeometry'
import type { RegionDraftModel, RegionValue } from './regionDraftModel'

export interface DrawingHandle { flushDrawing(): Promise<void> | undefined }
type Stroke = { id: number; points: Point[]; layer?: PictureLayer; before: PictureLayer[] }
type Props = { src: string; value: RegionValue; model: RegionDraftModel; cancel(): void }
const tools = [['ink', '画笔', Pencil], ['arrow', '箭头', ArrowUpRight], ['erase', '橡皮', Eraser]] as const

/** A local overlay on the already cropped, frozen picture. No access to the original document or its selection mask. */
export const RegionDraftDrawing = forwardRef<DrawingHandle, Props>(function RegionDraftDrawing({ src, value, model, cancel }, ref) {
  const image = useRef<HTMLImageElement>(null)
  const [size, setSize] = useState<Size>(value.drawing?.layers ?? value.region.crop)
  const [items, setItems] = useState(value.drawing?.layers.items ?? [])
  const [undo, setUndo] = useState<PictureLayer[][]>([])
  const [tool, setTool] = useState<typeof tools[number][0]>('ink')
  const [compare, setCompare] = useState(false)
  const [saving, setSaving] = useState(false)
  const gesture = useRef<Stroke | undefined>(undefined)
  const pending = useRef<Promise<void> | undefined>(undefined)
  const { width, height } = size
  const locked = model.props.disabled || saving
  const point = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    return { x: Math.min(width, Math.max(0, (e.clientX - box.left) * width / box.width)),
      y: Math.min(height, Math.max(0, (e.clientY - box.top) * height / box.height)) }
  }
  function start(e: PointerEvent<SVGSVGElement>) {
    if (gesture.current || locked || compare || !image.current?.naturalWidth || e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const layer = tool === 'erase' ? undefined : { kind: tool, id: crypto.randomUUID(),
      x: 0, y: 0, width: 0, height: 0, color: '#e72749', opacity: 1,
      strokeWidth: Math.max(1, width * 3.5 / e.currentTarget.getBoundingClientRect().width) / height }
    gesture.current = { id: e.pointerId, points: [], before: items, layer }
    track(e)
  }
  function track(e: PointerEvent<SVGSVGElement>) {
    const current = gesture.current
    if (!current || current.id !== e.pointerId || locked) return
    const { before, points, layer } = current, p = point(e)
    const last = points.at(-1)
    let next = items
    if (layer) {
      if (!last || last.x !== p.x || last.y !== p.y) points.push(p)
      if (layer.kind === 'ink' || points.length > 1)
        next = [...before, strokeLayer(layer, layer.kind === 'ink' ? points : [points[0], p], { width, height })]
    } else {
      // Erase the stroke touched, including arrowheads. The base image is never painted or erased.
      const hit = Array.from(e.currentTarget.querySelectorAll('path')).findLastIndex(path => path.isPointInStroke(p))
      if (hit >= 0) next = items.filter((_, i) => i !== hit)
    }
    setItems(next)
    if (e.type === 'pointerup') {
      if (next !== before) setUndo(history => [...history, before])
      gesture.current = undefined
    }
  }
  function cancelStroke() {
    if (gesture.current) setItems(gesture.current.before)
    gesture.current = undefined
  }
  async function commit() {
    if (!items.length) return model.annotate(value)
    const layers = { width, height, items }
    const snapshot = await pictureSnapshot(image.current!, layers, [])
    await model.annotate(value, { bytes: snapshot.image, layers })
  }
  useImperativeHandle(ref, () => ({
    flushDrawing() {
      if (pending.current) return pending.current
      if (!gesture.current && !undo.length && !value.drawing) return
      if (items === value.drawing?.layers.items) return
      setSaving(true)
      // Close and Send can arrive before PNG encoding completes. Both wait for precisely this edit.
      return pending.current = commit().finally(() => { pending.current = undefined; setSaving(false) })
    },
  }))
  const pointHint = value.region.point, crop = value.region.crop
  return <>
    <div className="region-draft__tools" role="toolbar" aria-label="标绘工具">
      {tools.map(([id, name, Icon]) => <button key={id} type="button" aria-pressed={tool === id} disabled={locked}
        title={id === 'erase' ? '擦除一整笔' : name} onClick={() => { setTool(id); setCompare(false) }}><Icon size={15}/>{name}</button>)}
      <button type="button" disabled={locked || !undo.length && !items.length} onClick={() => {
        setItems(undo.at(-1) ?? items.slice(0, -1)); setUndo(undo.slice(0, -1)); setCompare(false)
      }}><Undo2 size={15}/>撤销</button>
      <button type="button" disabled={locked} aria-pressed={compare} onClick={() => setCompare(!compare)}>
        <Eye size={15}/>{compare ? '显示笔迹' : '查看底图'}
      </button>
      <button type="button" disabled={locked} onClick={cancel}>取消补画</button>
    </div>
    <div className="region-draft__drawing" style={{ width: `min(100%, ${52 * width / height}vh)` }}>
      <img ref={image} src={src} draggable={false} alt="选中画面"
        onLoad={e => setSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })} />
      <svg aria-label="选区笔迹" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" data-tool={tool}
        onPointerDown={start} onPointerMove={track} onPointerUp={track} onLostPointerCapture={cancelStroke} onPointerCancel={cancelStroke}>
        {!compare && items.map(item => <g key={item.id} dangerouslySetInnerHTML={{ __html: pictureLayerSvg(item, width, height) }} />)}
      </svg>
      {!compare && pointHint && <span className="region-draft__point" title="点选位置" style={{
        left: (pointHint.x - crop.x) * 100 / crop.width + '%', top: (pointHint.y - crop.y) * 100 / crop.height + '%',
      }} />}
    </div>
  </>
})
