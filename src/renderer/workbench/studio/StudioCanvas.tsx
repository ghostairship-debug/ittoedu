import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { AlignHorizontalSpaceAround, Minus, Plus, Scan, Link2, GripVertical, BookOpen, FileText, Globe2, FolderSearch, Presentation, Table2, Image, Code2, Bot } from 'lucide-react'
import { studioLabels, type StudioKind } from '../../../shared/workbench/studioPlan'
import type { WorkflowState } from '../../../shared/workbench/workflow'
import { placeQuickBar, unionBoxes } from '../../editing/quickbar/placeQuickBar'
import { arrange, connect, type Board, type BoardSelection, type Point, type studioNodeLabels } from './board'

export const kindIcon = { worker: Bot, files: FolderSearch, webpage: BookOpen, search: Globe2, image: Image, html: Code2, docx: FileText, pptx: Presentation, xlsx: Table2 }
const stateName = { pending: '等待中', running: '运行中', succeeded: '已返回', failed: '失败', skipped: '已跳过' }
const width = 222, height = 126
type Drag = { ids?: string[]; start: Point; at: Point; pointerId: number; ratio: number; box: boolean; append: boolean; moved?: boolean }
export function StudioCanvas({ board, labels, selection, hand, onSelection, onInspect, onChange, onError, onAdd, workflow, children }: {
  board: Board; labels: ReturnType<typeof studioNodeLabels>; onChange(board: Board): void; onError(message: string): void; workflow?: WorkflowState
  selection: BoardSelection; hand: boolean; onSelection(selection: BoardSelection): void
  onInspect?(): void; onAdd(): void; children: ReactNode
}) {
  const [link, setLink] = useState('')
  const [camera, setCamera] = useState({ scale: 1, left: 0, top: 0 })
  const { scale } = camera
  const [moving, setMoving] = useState<Board['positions']>()
  const [context, setContext] = useState<Point>()
  const bar = useRef<HTMLDivElement>(null)
  const dragged = useRef(false)
  const viewport = useRef<HTMLDivElement>(null)
  const graph = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number }>()
  const drag = useRef<Drag | undefined>(undefined)
  const nodes = board.plan.nodes
  const selected = Array.isArray(selection) ? selection : []
  const positions = moving ?? board.positions
  const w = Math.max(0, ...nodes.map(n => positions[n.id].x)) + width
  const h = Math.max(0, ...nodes.map(n => positions[n.id].y)) + height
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
    if (!view?.clientWidth || !view.clientHeight || !nodes.length) return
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
  function placeActions() {
    const view = viewport.current, tools = bar.current
    if (!view || !tools || !view.clientWidth) return
    const bounds = view.getBoundingClientRect(), ratio = view.clientWidth / bounds.width
    const anchor = context
      ? { left: context.x, top: context.y, width: 0, height: 0 }
      : unionBoxes(Array.from(view.querySelectorAll('[data-selected=true]'), element => {
        const rect = element.getBoundingClientRect()
        return { left: (rect.left - bounds.left) * ratio, top: (rect.top - bounds.top) * ratio,
          width: rect.width * ratio, height: rect.height * ratio }
      }))
    if (!anchor) return
    const position = placeQuickBar(anchor, { left: 0, top: 0, right: view.clientWidth, bottom: view.clientHeight },
      { width: tools.offsetWidth, height: tools.offsetHeight })
    tools.style.left = position.left + 'px'
    tools.style.top = view.offsetTop + position.top + 'px'
  }
  useLayoutEffect(placeActions)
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
    placeActions()
  })
  useLayoutEffect(() => {
    const view = viewport.current!
    adapt()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(adapt)
    observer?.observe(view)
    view.addEventListener('wheel', wheel, { passive: false })
    return () => { observer?.disconnect(); view.removeEventListener('wheel', wheel) }
  }, [])
  useEffect(() => { if (link && !selected.includes(link)) setLink('') }, [selection, link])
  function menu(event: MouseEvent, target: BoardSelection) {
    event.preventDefault()
    event.stopPropagation()
    const view = viewport.current!, bounds = view.getBoundingClientRect(), ratio = view.clientWidth / bounds.width
    view.focus({ preventScroll: true })
    setLink('')
    onSelection(target)
    setContext({ x: (event.clientX - bounds.left) * ratio, y: (event.clientY - bounds.top) * ratio })
  }
  function begin(e: PointerEvent, id?: string) {
    if ((e.button !== 0 && e.button !== 1) || !viewport.current || link) return
    e.stopPropagation()
    dragged.current = false
    const append = e.shiftKey || e.ctrlKey || e.metaKey
    if (id && append) return
    const ids = id && !e.button ? selected.includes(id) ? selected : [id] : undefined
    if (ids && ids !== selected) onSelection(ids)
    const view = viewport.current
    if (!id) view.focus({ preventScroll: true })
    const area = !id && !e.button && (!hand || append)
    const ratio = view.clientWidth / view.getBoundingClientRect().width
    const bounds = graph.current!.getBoundingClientRect()
    drag.current = { ids, start: { x: e.clientX, y: e.clientY }, pointerId: e.pointerId,
      ratio, box: area, append, at: area ? { x: (e.clientX - bounds.left) * ratio / scale,
        y: (e.clientY - bounds.top) * ratio / scale } : { x: view.scrollLeft, y: view.scrollTop } }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  function move(e: PointerEvent) {
    const gesture = drag.current
    if (!gesture || gesture.pointerId !== e.pointerId || !viewport.current) return
    const { at, ids, start, ratio } = gesture, dx = (e.clientX - start.x) * ratio, dy = (e.clientY - start.y) * ratio
    if (!gesture.moved && Math.hypot(dx, dy) < 3) return
    gesture.moved = true
    if (gesture.box) {
      setBox({ left: at.x + Math.min(0, dx / scale), top: at.y + Math.min(0, dy / scale),
        width: Math.abs(dx / scale), height: Math.abs(dy / scale) })
    } else if (!ids) {
      viewport.current.scrollLeft = at.x - dx
      viewport.current.scrollTop = at.y - dy
    } else {
      const offset = (axis: keyof Point, distance: number) => {
        const values = ids.map(id => board.positions[id][axis])
        return Math.min(60000 - Math.max(...values), Math.max(-Math.min(...values), Math.round(distance / scale)))
      }
      const x = offset('x', dx), y = offset('y', dy), next = { ...board.positions }
      for (const id of ids) next[id] = { x: next[id].x + x, y: next[id].y + y }
      setMoving(next)
    }
  }
  function commitPositions(next: Board['positions']) {
    if (nodes.some(({ id }) => next[id].x !== board.positions[id].x || next[id].y !== board.positions[id].y)) {
      onChange({ ...board, positions: next })
    }
  }
  function finish(e: PointerEvent) {
    const gesture = drag.current
    if (!gesture || e.pointerId !== gesture.pointerId) return
    if (e.type === 'pointerup') {
      if (moving) { commitPositions(positions); dragged.current = true }
      else if (gesture.box && box) {
        const inside = nodes.filter(({ id }) => {
          const p = positions[id]
          return p.x < box.left + box.width && p.x + width > box.left && p.y < box.top + box.height && p.y + height > box.top
        }).map(n => n.id)
        onSelection(gesture.append ? [...new Set([...selected, ...inside])] : inside)
      } else if (!gesture.ids && !gesture.moved) onSelection([])
    }
    setBox(undefined)
    setMoving(undefined)
    drag.current = undefined
  }
  function select(id: string) {
    if (link && link !== id) {
      try { onChange(connect(board, link, id)) } catch (error) { onError((error as Error).message) }
    }
    setLink('')
    onSelection([id])
  }
  return <div className="studio-stage" onPointerDownCapture={e => {
    if (context && !bar.current?.contains(e.target as Node)) setContext(undefined)
  }} onKeyDown={e => {
    if (link && e.key === 'Escape') { e.preventDefault(); setLink('') }
    if (context && e.key === 'Escape') { e.preventDefault(); setContext(undefined) }
  }}>
    <div className="studio-viewport" ref={viewport} data-lasso={!hand} tabIndex={-1} onScroll={placeActions} onPointerDown={e => {
      if ((e.target as HTMLElement).closest('.studio-node,.studio-wire')) return
      setLink(''); begin(e)
    }} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
      <div className="studio-plane" style={{ width: `calc(200% + ${w * scale}px)`, height: `calc(200% + ${h * scale}px)` }}>
        <div className="studio-graph" ref={graph} style={{ width: w, height: h, left: `calc(50% - ${w * scale / 2}px)`,
          top: `calc(50% - ${h * scale / 2}px)`, transform: 'scale(' + scale + ')' }}>
          <svg width={w} height={h} className="studio-wires">
            {nodes.flatMap(n => n.needs.map(source => {
              const a = positions[source], b = positions[n.id], bend = Math.max(42, Math.abs(b.x - a.x - width) * .5)
              const d = `M${a.x + width} ${a.y + height / 2} C${a.x + width + bend} ${a.y + height / 2},${b.x - bend} ${b.y + height / 2},${b.x} ${b.y + height / 2}`
              const edge = { from: source, to: n.id }
              const active = !Array.isArray(selection) && selection.from === source && selection.to === n.id
              const pick = () => { setLink(''); onSelection(edge) }
              return <g key={source + '/' + n.id} className="studio-wire" role="button" tabIndex={0}
                aria-label={`连线：${labels.get(source)!.title} → ${labels.get(n.id)!.title}`} aria-pressed={active} data-selected={active}
                onContextMenu={event => menu(event, edge)} onClick={event => { event.currentTarget.focus({ preventScroll: true }); pick() }}
                onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick() } }}>
                <path d={d} className={selected.includes(source) || selected.includes(n.id) ? 'active' : ''}/>
                <path d={d} className="studio-wire-target" vectorEffect="non-scaling-stroke"/>
              </g>
            }))}
          </svg>
          {box && <span className="studio-selection" style={box}/>}
          {nodes.map(node => {
            const { number, label, title } = labels.get(node.id)!
            const Icon = kindIcon[node.kind as StudioKind], point = positions[node.id], status = workflow?.nodes[node.id]?.status
            const save = workflow?.nodes[node.id + ':save']
            const badge = save && status === 'succeeded'
              ? ({ pending: '待保存', running: '保存中', succeeded: '已保存', failed: '保存失败', skipped: '未保存' })[save.status]
              : status ? stateName[status] : undefined
            const active = selected.includes(node.id)
            return <div key={node.id} className="studio-node" style={{ left: point.x, top: point.y, width, height }}
              data-selected={active} data-link={link === node.id} data-kind={node.kind}
              onContextMenu={event => menu(event, active ? selected : [node.id])}>
              <button type="button" className="studio-node-body" onPointerDown={e => begin(e, node.id)}
                onDoubleClick={onInspect} onClick={e => {
                if (dragged.current && e.detail) { dragged.current = false; return }
                if (!link && (e.shiftKey || e.ctrlKey || e.metaKey)) {
                  onSelection(active ? selected.filter(id => id !== node.id) : [...selected, node.id])
                } else select(node.id)
              }} aria-pressed={active}>
                <span><Icon size={15}/>{studioLabels[node.kind]}<small>{number}{badge && <> · <b>{badge}</b></>}</small><GripVertical size={14}/></span>
                <strong>{label}</strong><em>{node.task || '双击填写任务'}</em>
              </button>
              <button type="button" className="studio-socket" aria-label={'从' + title + '连线'} aria-pressed={link === node.id}
                onPointerDown={e => e.stopPropagation()} onClick={() => { setLink(link === node.id ? '' : node.id); onSelection([node.id]) }}><Link2 size={13}/></button>
            </div>
          })}
        </div>
      </div>
    </div>
    {!nodes.length && <button type="button" className="studio-add-first" onClick={onAdd}><Plus size={17}/>添加第一个节点</button>}
    {children && <div ref={bar} role="toolbar" className="studio-node-actions" aria-label="工作流选区操作"
      hidden={!!link || !!moving || !!box} data-context={!!context}
      onClick={event => { if (!(event.target as Element).closest('[popovertarget]')) setContext(undefined) }}>
      {children}
    </div>}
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
