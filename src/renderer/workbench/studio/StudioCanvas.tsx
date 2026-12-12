import { useEffect, useEffectEvent, useRef, useState, type PointerEvent } from 'react'
import { AlignHorizontalSpaceAround, Minus, Plus, Scan, Link2, GripVertical, BookOpen, FileText, Globe2, FolderSearch, Presentation, Table2, Image, Code2, Bot } from 'lucide-react'
import { studioLabels, type StudioKind } from '../../../shared/workbench/studioPlan'
import type { WorkflowState } from '../../../shared/workbench/workflow'
import { arrange, connect, type Board, type Point } from './board'

export const kindIcon = { worker: Bot, files: FolderSearch, webpage: BookOpen, search: Globe2, image: Image, html: Code2, docx: FileText, pptx: Presentation, xlsx: Table2 }
const stateName = { pending: '等待中', running: '运行中', succeeded: '已返回', failed: '失败', skipped: '已跳过' }
const width = 222, height = 126
type Drag = { id?: string; start: Point; at: Point; pointerId: number }
export function StudioCanvas({ board, selected, onSelect, onChange, onError, workflow }: {
  board: Board; selected: string; onSelect(id: string): void; onChange(board: Board): void; onError(message: string): void; workflow?: WorkflowState
}) {
  const [link, setLink] = useState('')
  const [scale, setScale] = useState(1)
  const [moving, setMoving] = useState<{ id: string; point: Point }>()
  const viewport = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | undefined>(undefined)
  const nodes = board.plan.nodes
  const positions = moving ? { ...board.positions, [moving.id]: moving.point } : board.positions
  const w = Math.max(...nodes.map(n => positions[n.id].x)) + width + 52
  const h = Math.max(...nodes.map(n => positions[n.id].y)) + height + 52
  const automatic = useRef(true)
  const zoom = (value: number, auto = false) => {
    automatic.current = auto
    setScale(Math.max(.2, Math.min(2, value)))
  }
  const fit = () => {
    const view = viewport.current
    if (!view?.clientWidth) return
    view.scrollLeft = view.scrollTop = 0
    zoom(Math.min(1, view.clientWidth / w, view.clientHeight / h), true)
  }
  // Keep the whole graph visible through window changes until the user sets their own zoom.
  const adapt = useEffectEvent(() => { if (automatic.current && !drag.current) fit() })
  useEffect(() => {
    const view = viewport.current
    if (!view) return
    const id = requestAnimationFrame(adapt)
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(adapt)
    observer?.observe(view)
    return () => { cancelAnimationFrame(id); observer?.disconnect() }
  }, [])
  useEffect(() => { if (!nodes.some(n => n.id === link)) setLink('') }, [nodes, link])
  function begin(e: PointerEvent, id?: string) {
    if (e.button !== 0 || !viewport.current || link) return
    e.stopPropagation()
    if (id) onSelect(id)
    const view = viewport.current
    drag.current = { id, start: { x: e.clientX, y: e.clientY }, pointerId: e.pointerId, at: id ? positions[id] : { x: view.scrollLeft, y: view.scrollTop } }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  function move(e: PointerEvent) {
    const gesture = drag.current
    if (!gesture || gesture.pointerId !== e.pointerId || !viewport.current) return
    const { at, id, start } = gesture, dx = e.clientX - start.x, dy = e.clientY - start.y
    if (!id) {
      viewport.current.scrollLeft = at.x - dx
      viewport.current.scrollTop = at.y - dy
    } else {
      const coord = (value: number) => Math.min(60000, Math.max(14, Math.round(value)))
      setMoving({ id, point: { x: coord(at.x + dx / scale), y: coord(at.y + dy / scale) } })
    }
  }
  function finish(e: PointerEvent) {
    if (e.pointerId !== drag.current?.pointerId) return
    if (moving && e.type === 'pointerup') onChange({ ...board, positions })
    setMoving(undefined)
    drag.current = undefined
  }
  function select(id: string) {
    if (link && link !== id) {
      try { onChange(connect(board, link, id)) } catch (error) { onError((error as Error).message) }
    }
    setLink('')
    onSelect(id)
  }
  return <div className="studio-stage">
    <div className="studio-viewport" ref={viewport} onPointerDown={e => {
      if ((e.target as HTMLElement).closest('.studio-node')) return
      setLink(''); begin(e)
    }} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish}
    onWheel={e => { if (e.ctrlKey || e.metaKey) zoom(scale * (e.deltaY < 0 ? 1.1 : .9)) }}>
      <div style={{ width: w * scale, height: h * scale, position: 'relative', overflow: 'clip' }}>
        <div style={{ width: w, height: h, transform: 'scale(' + scale + ')', transformOrigin: '0 0' }}>
          <svg width={w} height={h} aria-hidden="true" className="studio-wires">
            {nodes.flatMap(n => n.needs.map(source => {
              const a = positions[source], b = positions[n.id], bend = Math.max(42, Math.abs(b.x - a.x - width) * .5)
              return <path key={source + '/' + n.id} className={selected === source || selected === n.id ? 'active' : ''}
                d={`M${a.x + width} ${a.y + height / 2} C${a.x + width + bend} ${a.y + height / 2},${b.x - bend} ${b.y + height / 2},${b.x} ${b.y + height / 2}`} />
            }))}
          </svg>
          {nodes.map((node, index) => {
            const Icon = kindIcon[node.kind as StudioKind], point = positions[node.id], status = workflow?.nodes[node.id]?.status
            return <div key={node.id} className="studio-node" style={{ left: point.x, top: point.y, width, height }}
              data-selected={selected === node.id} data-link={link === node.id} data-kind={node.kind} onPointerDown={e => begin(e, node.id)}>
              <button type="button" className="studio-node-body" onClick={() => select(node.id)} aria-pressed={selected === node.id}>
                <span><Icon size={15}/>{studioLabels[node.kind]}<small>{status ? stateName[status] : String(index + 1).padStart(2, '0')}</small><GripVertical size={14}/></span>
                <strong>{node.label || '未命名节点'}</strong><em>{node.task || '填写任务内容'}</em>
              </button>
              <button type="button" className="studio-socket" aria-label={'从' + node.label + '连线'} aria-pressed={link === node.id}
                onPointerDown={e => e.stopPropagation()} onClick={() => { setLink(link === node.id ? '' : node.id); onSelect(node.id) }}><Link2 size={13}/></button>
            </div>
          })}
        </div>
      </div>
    </div>
    {link && <button type="button" className="studio-tip" onClick={() => setLink('')}>点击目标节点添加或移除连接 · 取消</button>}
    <div className="studio-zoom">
      <button type="button" title="缩小" onClick={() => zoom(scale / 1.16)}><Minus size={15}/></button>
      <button type="button" title="还原大小" onClick={() => zoom(1)}>{Math.round(scale * 100)}%</button>
      <button type="button" title="放大" onClick={() => zoom(scale * 1.16)}><Plus size={15}/></button>
      <button type="button" title="适应窗口" onClick={fit}><Scan size={15}/></button>
      <button type="button" title="自动排列" onClick={() => onChange({ ...board, positions: arrange(nodes) })}><AlignHorizontalSpaceAround size={15}/></button>
    </div>
  </div>
}
