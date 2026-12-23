import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { AlignHorizontalSpaceAround, Minus, Plus, Scan, Link2, GripVertical, BookOpen, FileText, Globe2, FolderSearch, Presentation, Table2, Image, Code2, Bot } from 'lucide-react'
import { studioLabels, type StudioKind } from '../../../shared/workbench/studioPlan'
import type { WorkflowState } from '../../../shared/workbench/workflow'
import { arrange, connect, type Board, type Point } from './board'

export const kindIcon = { worker: Bot, files: FolderSearch, webpage: BookOpen, search: Globe2, image: Image, html: Code2, docx: FileText, pptx: Presentation, xlsx: Table2 }
const stateName = { pending: '等待中', running: '运行中', succeeded: '已返回', failed: '失败', skipped: '已跳过' }
const width = 222, height = 126
type Drag = { id?: string; start: Point; at: Point; pointerId: number; ratio: number; box?: boolean }
export function StudioCanvas({ board, selected, selection, lasso, onSelect, onSelection, onChange, onError, workflow }: {
  board: Board; selected: string; onSelect(id: string): void; onChange(board: Board): void; onError(message: string): void; workflow?: WorkflowState
  selection: string[]; lasso: boolean; onSelection(ids: string[]): void
}) {
  const [link, setLink] = useState('')
  const [camera, setCamera] = useState({ scale: 1, left: 0, top: 0 })
  const { scale } = camera
  const [moving, setMoving] = useState<{ id: string; point: Point }>()
  const viewport = useRef<HTMLDivElement>(null)
  const graph = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number }>()
  const drag = useRef<Drag | undefined>(undefined)
  const nodes = board.plan.nodes
  const positions = moving ? { ...board.positions, [moving.id]: moving.point } : board.positions
  const w = Math.max(...nodes.map(n => positions[n.id].x)) + width
  const h = Math.max(...nodes.map(n => positions[n.id].y)) + height
  const automatic = useRef(true)
  const size = useRef({ width: 0, height: 0 })
  // Leave a viewport of space on either side so even a small graph can be panned.
  // Commit the scroll position after the scaled plane has its new dimensions.
  useLayoutEffect(() => {
    const view = viewport.current!
    view.scrollLeft = camera.left
    view.scrollTop = camera.top
  }, [camera])
  const fit = (points = board.positions) => {
    const view = viewport.current
    if (!view?.clientWidth || !view.clientHeight) return
    const xs = nodes.map(n => points[n.id].x), ys = nodes.map(n => points[n.id].y)
    const left = Math.min(...xs), top = Math.min(...ys)
    const right = Math.max(...xs) + width, bottom = Math.max(...ys) + height
    const next = Math.max(.2, Math.min(1, view.clientWidth / (right - left + 56), view.clientHeight / (bottom - top + 56)))
    automatic.current = true
    setCamera({ scale: next, left: (view.clientWidth + (left + right) * next) / 2, top: (view.clientHeight + (top + bottom) * next) / 2 })
  }
  const zoom = (value: number, anchor?: Point) => {
    const view = viewport.current
    if (!view || drag.current) return
    const next = Math.max(.2, Math.min(2, value))
    const x = view.clientWidth - (anchor?.x ?? view.clientWidth / 2)
    const y = view.clientHeight - (anchor?.y ?? view.clientHeight / 2)
    automatic.current = false
    setCamera({ scale: next, left: x + (view.scrollLeft - x) * next / scale, top: y + (view.scrollTop - y) * next / scale })
  }
  const wheel = useEffectEvent((e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    const view = viewport.current!, bounds = view.getBoundingClientRect()
    zoom(scale * (e.deltaY < 0 ? 1.1 : .9), {
      x: (e.clientX - bounds.left) * view.clientWidth / bounds.width,
      y: (e.clientY - bounds.top) * view.clientHeight / bounds.height,
    })
  })
  const adapt = useEffectEvent(() => {
    const view = viewport.current!
    const { clientWidth: width, clientHeight: height } = view
    const last = size.current
    if (!width || !height || (last.width === width && last.height === height)) return
    size.current = { width, height }
    if (automatic.current) fit()
    else {
      view.scrollLeft += (width - last.width) / 2
      view.scrollTop += (height - last.height) / 2
    }
  })
  useLayoutEffect(() => {
    const view = viewport.current!
    adapt()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(adapt)
    observer?.observe(view)
    view.addEventListener('wheel', wheel, { passive: false })
    return () => { observer?.disconnect(); view.removeEventListener('wheel', wheel) }
  }, [])
  useEffect(() => { if (!nodes.some(n => n.id === link)) setLink('') }, [nodes, link])
  function begin(e: PointerEvent, id?: string) {
    if (e.button !== 0 || !viewport.current || link) return
    e.stopPropagation()
    if (id && (lasso || e.shiftKey || e.ctrlKey || e.metaKey)) return
    if (id) onSelect(id)
    const view = viewport.current
    const area = !id && (lasso || e.shiftKey)
    const ratio = view.clientWidth / view.getBoundingClientRect().width
    const bounds = graph.current!.getBoundingClientRect()
    drag.current = { id, start: { x: e.clientX, y: e.clientY }, pointerId: e.pointerId,
      ratio, box: area, at: id ? positions[id] : area ? { x: (e.clientX - bounds.left) * ratio / scale,
        y: (e.clientY - bounds.top) * ratio / scale } : { x: view.scrollLeft, y: view.scrollTop } }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  function move(e: PointerEvent) {
    const gesture = drag.current
    if (!gesture || gesture.pointerId !== e.pointerId || !viewport.current) return
    const { at, id, start, ratio } = gesture, dx = (e.clientX - start.x) * ratio, dy = (e.clientY - start.y) * ratio
    if (gesture.box) {
      setBox({ left: at.x + Math.min(0, dx / scale), top: at.y + Math.min(0, dy / scale),
        width: Math.abs(dx / scale), height: Math.abs(dy / scale) })
    } else if (!id) {
      viewport.current.scrollLeft = at.x - dx
      viewport.current.scrollTop = at.y - dy
    } else {
      const coord = (value: number) => Math.min(60000, Math.max(14, Math.round(value)))
      setMoving({ id, point: { x: coord(at.x + dx / scale), y: coord(at.y + dy / scale) } })
    }
  }
  function commitPositions(next: Board['positions']) {
    if (nodes.some(({ id }) => next[id].x !== board.positions[id].x || next[id].y !== board.positions[id].y)) {
      onChange({ ...board, positions: next })
    }
  }
  function finish(e: PointerEvent) {
    if (e.pointerId !== drag.current?.pointerId) return
    if (moving && e.type === 'pointerup') commitPositions(positions)
    if (drag.current?.box && e.type === 'pointerup') onSelection(box ? nodes.filter(({ id }) => {
      const p = positions[id]
      return p.x < box.left + box.width && p.x + width > box.left && p.y < box.top + box.height && p.y + height > box.top
    }).map(n => n.id) : [])
    setBox(undefined)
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
  return <div className="studio-stage" onKeyDown={e => {
    if (link && e.key === 'Escape') { e.preventDefault(); setLink('') }
  }}>
    <div className="studio-viewport" ref={viewport} data-lasso={lasso} onPointerDown={e => {
      if ((e.target as HTMLElement).closest('.studio-node')) return
      setLink(''); begin(e)
    }} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
      <div className="studio-plane" style={{ width: `calc(200% + ${w * scale}px)`, height: `calc(200% + ${h * scale}px)` }}>
        <div className="studio-graph" ref={graph} style={{ width: w, height: h, left: `calc(50% - ${w * scale / 2}px)`,
          top: `calc(50% - ${h * scale / 2}px)`, transform: 'scale(' + scale + ')' }}>
          <svg width={w} height={h} aria-hidden="true" className="studio-wires">
            {nodes.flatMap(n => n.needs.map(source => {
              const a = positions[source], b = positions[n.id], bend = Math.max(42, Math.abs(b.x - a.x - width) * .5)
              return <path key={source + '/' + n.id} className={selected === source || selected === n.id ? 'active' : ''}
                d={`M${a.x + width} ${a.y + height / 2} C${a.x + width + bend} ${a.y + height / 2},${b.x - bend} ${b.y + height / 2},${b.x} ${b.y + height / 2}`} />
            }))}
          </svg>
          {box && <span className="studio-selection" style={box}/>}
          {nodes.map((node, index) => {
            const Icon = kindIcon[node.kind as StudioKind], point = positions[node.id], status = workflow?.nodes[node.id]?.status
            const save = workflow?.nodes[node.id + ':save']
            const badge = save && status === 'succeeded'
              ? ({ pending: '待保存', running: '保存中', succeeded: '已保存', failed: '保存失败', skipped: '未保存' })[save.status]
              : status ? stateName[status] : String(index + 1).padStart(2, '0')
            const active = selection.length ? selection.includes(node.id) : selected === node.id
            return <div key={node.id} className="studio-node" style={{ left: point.x, top: point.y, width, height }}
              data-selected={active} data-link={link === node.id} data-kind={node.kind} onPointerDown={e => begin(e, node.id)}>
              <button type="button" className="studio-node-body" onClick={e => {
                if (!link && (lasso || e.shiftKey || e.ctrlKey || e.metaKey)) {
                  onSelection(selection.includes(node.id) ? selection.filter(id => id !== node.id) : [...selection, node.id])
                } else select(node.id)
              }} aria-pressed={active}>
                <span><Icon size={15}/>{studioLabels[node.kind]}<small>{badge}</small><GripVertical size={14}/></span>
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
      <button type="button" title="适应窗口" onClick={() => fit()}><Scan size={15}/></button>
      <button type="button" title="自动排列" onClick={() => {
        const positions = arrange(nodes)
        commitPositions(positions); fit(positions)
      }}><AlignHorizontalSpaceAround size={15}/></button>
    </div>
  </div>
}
