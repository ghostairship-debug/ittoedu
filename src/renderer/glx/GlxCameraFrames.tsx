import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Camera, Check, Expand, Focus, RefreshCw, RotateCw, Route, Scan, ScanLine } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { fromScreen, resize, screenRect, snapRect, toScreen, turn, visualFrame, type Guide, type Projection } from './glxSurfaceGeometry'
import type { GlxSurfaceProps, GlxViewport } from './GlxSurface'
import './GlxCameraFrames.css'

type Lens = ProjectData['canvas']['cameras'][number]
type Block = ProjectData['canvas']['blocks'][number]
type Rect = NonNullable<Lens['viewport']>
type Size = Pick<Rect, 'w' | 'h'>
type Point = Pick<Rect, 'x' | 'y'>
type Screen = Size & Projection
type Shot = { viewport: Rect; rotation?: number }
type Destination = Shot | { blockId: string }
type Edit = GlxSurfaceProps['onEdit']
export const newCameraTiming = { seconds: .4, easing: 'ease-in-out' } as const
type Drag = {
  pointerId: number; start: Point; box: Rect; id?: string; edge?: string; angle: number; edit: Edit
}

interface Props {
  tools: HTMLDivElement | null
  page: Size & { id: string }
  blocks: Block[]
  visible: Block[]
  selected?: Rect
  cameras: Lens[]
  initialId?: string
  screen: Screen
  hand: boolean
  pending: boolean
  onEdit: Edit
  save: (operations: Parameters<Edit>[0], edit?: Edit) => Promise<boolean>
  route?: NonNullable<ProjectData['canvas']['routes']>[number]
  onEnter?: (id: string) => void
  onGuides: (guides: Guide[]) => void
  fit: (rect: Rect, rotation?: number) => void
  exit: () => void
}

export function lensRect(lens: Lens | undefined, blocks: Block[]): Rect | undefined {
  if (!lens || lens.viewport) return lens?.viewport
  const block = blocks.find(item => item.id === lens.blockId)
  if (!block) return
  const { x, y, w, h } = visualFrame(block)
  return { x, y, w, h }
}

function rotatedBounds(rect: Rect, angle = 0) {
  const c = Math.abs(Math.cos(angle * Math.PI / 180)), s = Math.abs(Math.sin(angle * Math.PI / 180))
  const w = rect.w * c + rect.h * s, h = rect.h * c + rect.w * s
  return { x: rect.x + (rect.w - w) / 2, y: rect.y + (rect.h - h) / 2, w, h }
}

export function fitLens(target: Rect, rect: Rect, size: Size, rotation = 0, angle = 0): GlxViewport {
  const bounds = rotatedBounds(rect, angle + rotation)
  const zoom = Math.min(Math.max(1, size.w - 76) / bounds.w, Math.max(1, size.h - 76) / bounds.h)
  return { zoom, pan: turn({
    x: (target.x + target.w / 2 - rect.x - rect.w / 2) * zoom,
    y: (target.y + target.h / 2 - rect.y - rect.h / 2) * zoom,
  }, rotation) }
}

function enclosing(rects: Rect[]): Rect {
  const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y))
  return { x, y, w: Math.max(...rects.map(r => r.x + r.w)) - x, h: Math.max(...rects.map(r => r.y + r.h)) - y }
}
const edges = ['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se']
const sides = ['n', 's', 'w', 'e']

export function GlxCameraFrames({ tools, page, selected, visible, blocks, cameras, screen, hand,
  initialId, save, onEdit, fit, exit, pending, route, onEnter, onGuides }: Props) {
  const arrow = useId()
  const [current, select] = useState(initialId)
  const [paths, setPaths] = useState(true)
  const [drawing, setDrawing] = useState(false)
  const [draft, setDraft] = useState<Shot>()
  const layer = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const { zoom, rotation } = screen
  const camera = cameras.find(c => c.id === current) ?? cameras[0]
  const area = lensRect(camera, blocks)
  function place(rect: Rect, angle = 0) {
    const { x, y, w, h } = screenRect(screen, rect)
    return { left: x, top: y, width: w, height: h, transform: 'rotate(' + (rotation + angle) + 'deg)' }
  }
  function capture(rect: Rect = { x: 0, y: 0, w: screen.w, h: screen.h }): Shot {
    const w = rect.w / zoom, h = rect.h / zoom
    if (!rotation) return { viewport: { ...fromScreen(screen, rect), w, h }, rotation: 0 }
    const p = fromScreen(screen, { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 })
    return { viewport: { x: p.x - w / 2, y: p.y - h / 2, w, h }, rotation: -rotation || 0 }
  }
  const frames = cameras.flatMap((item, i) => {
    const moving = draft && !drawing && current === item.id ? draft : undefined
    const rect = moving?.viewport ?? lensRect(item, blocks)
    const angle = moving?.rotation ?? item.rotation ?? 0
    const stops = route?.stops.flatMap((s, index) => s.cameraId === item.id ? [index + 1] : [])
    const order = stops ? stops.join('·') || '–' : String(i + 1)
    const label = stops?.map(index => route?.stops[index - 1].label).filter(Boolean).join(' / ')
    return rect ? [{ item, rect, order, label, angle, box: place(rect, angle) }] : []
  })
  // Preserve gaps between stops on different pages. An author path is never a reader trigger.
  const trail = route ? route.stops.map(stop => frames.find(f => f.item.id === stop.cameraId)) : frames
  const centers = trail.map(f => f && { x: f.box.left + f.box.width / 2, y: f.box.top + f.box.height / 2 })

  function cancel() {
    const id = drag.current?.pointerId
    drag.current = null
    if (id !== undefined && layer.current?.hasPointerCapture(id)) layer.current.releasePointerCapture(id)
    setDraft(undefined)
    onGuides([])
  }
  useLayoutEffect(() => { if (drag.current) cancel() }, [blocks, cameras, screen.w, screen.h, screen.left, screen.top, zoom])
  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    if (drag.current || drawing) { cancel(); setDrawing(false) }
    else exit()
  }
  async function create(target: Destination, edit = onEdit) {
    const id = crypto.randomUUID()
    let i = cameras.length + 1
    while (cameras.some(item => item.name === '镜头 ' + i)) i++
    const next = { ...target, pageId: page.id, id, name: '镜头 ' + i, ...newCameraTiming }
    if (await save([{ op: 'camera.add', camera: next }], edit)) {
      select(id)
      setDrawing(false)
    }
  }
  function update(patch: Destination, id = camera?.id, edit = onEdit) {
    if (!id) return create(patch, edit)
    return save([{ op: 'camera.update', cameraId: id, patch }], edit)
  }
  function down(event: PointerEvent<HTMLDivElement>) {
    if (hand || pending || drag.current || event.button !== 0) return
    const node = event.target as HTMLElement
    const id = node.closest<HTMLElement>('[data-camera-id]')?.dataset.cameraId
    const frame = frames.find(entry => entry.item.id === id)
    if (!drawing && !frame) return
    event.stopPropagation()
    event.preventDefault()
    const host = event.currentTarget
    host.focus({ preventScroll: true })
    const edge = node.closest('[data-camera-rotate]') ? 'rotate' : node.dataset.cameraResize
    if (!drawing && frame) {
      select(frame.item.id)
      if (frame.item.blockId && edge !== 'rotate') return
    }
    const bounds = host.getBoundingClientRect()
    const start = { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
    const box = !drawing && frame ? frame.rect : { ...start, w: 0, h: 0 }
    drag.current = { start, box, edit: onEdit, edge, angle: frame?.angle ?? 0,
      id: drawing ? undefined : id, pointerId: event.pointerId }
    host.setPointerCapture(event.pointerId)
  }
  function move(event: PointerEvent, end = false) {
    const action = drag.current
    if (!action || action.pointerId !== event.pointerId) return
    event.stopPropagation()
    const { start, box, edge, id, edit, angle } = action
    const bounds = layer.current!.getBoundingClientRect()
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top
    const dx = x - start.x, dy = y - start.y
    if (Math.hypot(dx, dy) < 2) {
      if (end) cancel()
      else { setDraft(undefined); onGuides([]) }
      return
    }
    const delta = turn({ x: dx / zoom, y: dy / zoom }, -rotation)
    let next: Shot
    if (!id) {
      next = capture({ x: Math.min(start.x, x), y: Math.min(start.y, y), w: Math.abs(dx), h: Math.abs(dy) })
    } else if (edge === 'rotate') {
      const p = toScreen(screen, { x: box.x + box.w / 2, y: box.y + box.h / 2 })
      const raw = Math.atan2(y - p.y, x - p.x) - Math.atan2(start.y - p.y, start.x - p.x)
      const degrees = ((angle + raw * 180 / Math.PI) % 360 + 540) % 360 - 180
      next = { viewport: box, rotation: event.shiftKey ? Math.round(degrees / 15) * 15 : Math.round(degrees * 10) / 10 }
    } else if (edge) {
      next = { viewport: resize(box, delta, edge, angle, event.shiftKey), rotation: angle }
    } else {
      const viewport = { ...box, x: box.x + delta.x, y: box.y + delta.y }
      const snap = event.altKey ? { x: 0, y: 0, guides: [] } : snapRect(rotatedBounds(viewport, angle),
        [{ x: 0, y: 0, w: page.w, h: page.h }, ...visible.map(visualFrame)], 4 / zoom)
      onGuides(end ? [] : snap.guides)
      next = { viewport: { ...viewport, x: viewport.x + snap.x, y: viewport.y + snap.y }, rotation: angle }
    }
    setDraft(next)
    if (!end) return
    drag.current = null
    if (!id && Math.min(Math.abs(dx), Math.abs(dy)) < 5) { setDraft(undefined); return }
    const write = !id ? create(next, edit) : edge === 'rotate'
      ? save([{ op: 'camera.update', cameraId: id, patch: { rotation: next.rotation } }], edit)
      : update({ viewport: next.viewport }, id, edit)
    void write.finally(() => setDraft(undefined))
  }

  function viewPreset(mode: string) {
    const pageRect = { x: 0, y: 0, w: page.w, h: page.h }
    if (mode === 'page') fit(pageRect)
    if (mode === 'visible') fit(enclosing([pageRect, ...visible.map(visualFrame)]))
    if (mode === 'all') fit(enclosing([pageRect, ...blocks.map(visualFrame), ...frames.map(frame => rotatedBounds(frame.rect, frame.angle))]))
    if (mode === 'chosen' && selected) fit(selected)
    if (mode === 'camera' && area) fit(area, camera?.rotation)
  }

  return <>
    <div className="glx-camera-layer" ref={layer} tabIndex={-1} data-draw={drawing && !hand} data-hand={hand}
      onPointerDown={down} onPointerMove={event => move(event)} onPointerUp={event => move(event, true)}
      onPointerCancel={cancel} onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) cancel() }}
      onKeyDown={escape}>
      {paths && centers.length > 1 && <svg className="glx-camera-route" aria-hidden="true">
        <defs><marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0 0L10 5 0 10Z" fill="currentColor" />
        </marker></defs>
        {centers.map((p, i) => {
          const last = centers[i - 1]
          return p && <g key={i}>
            {last && <polyline markerEnd={'url(#' + arrow + ')'} points={last.x + ',' + last.y + ' ' + p.x + ',' + p.y} />}
            <circle cx={p.x} cy={p.y} r={3} />
          </g>
        })}
      </svg>}
      {frames.map(({ item, order, label, box, angle }) => {
        const active = item.id === camera?.id
        if (!active && !paths) return null
        const free = !item.blockId
        return <div key={item.id} className="glx-camera-frame" style={box} data-camera-id={item.id}
          data-active={active} data-fixed={free}>
          <span className="glx-camera-label" title={item.name + (free ? ' · 拖动取景框' : ' · 跟随放置') + (label ? ' · ' + label : '')}
            style={{ top: box.top > 29 ? -26 : 8, left: Math.max(8, 6 - box.left),
              maxWidth: Math.max(32, Math.min(186, box.width - 16)) }}>
            {order}　{label || item.name}{angle !== 0 && ' · ' + angle + '°'}{item.initial && ' · 首镜头'}{!free && ' · 跟随'}
          </span>
          {active && <span data-camera-rotate title="旋转镜头 · Shift 按 15° 对齐" style={box.height < 56
            ? { top: -20, right: -14 } : undefined}><RotateCw /></span>}
          {active && free && sides.map(side => <i key={side} data-camera-move={side} />)}
          {active && free && edges.map(edge => <span key={edge} data-camera-resize={edge} style={{
            left: edge.includes('w') ? 0 : edge.includes('e') ? '100%' : '50%',
            top: edge.includes('n') ? 0 : edge.includes('s') ? '100%' : '50%', cursor: edge + '-resize',
          }} />)}
        </div>
      })}
      {draft && drawing && <div className="glx-camera-drawing" style={place(draft.viewport, draft.rotation)} />}
      {drawing && !draft && <span className="glx-camera-tip">拖框创建镜头 · Esc 取消</span>}
      {!drawing && !camera && <span className="glx-camera-tip">平移或缩放后存下当前视口，也可直接框选</span>}
    </div>
    {tools && createPortal(<div className="glx-camera-bar" onKeyDown={escape}>
      <button type="button" onClick={exit} aria-label="结束取景" title="结束取景，回到原视野 (Esc)"><Check />结束取景</button>
      <select aria-label="选择取景镜头" value={camera?.id ?? ''} disabled={!camera || pending}
        onChange={e => {
          const item = cameras.find(c => c.id === e.target.value)
          select(item?.id)
          setDrawing(false)
          const rect = lensRect(item, blocks)
          if (rect) fit(rect, item?.rotation)
        }}>
        {!camera && <option value="">尚无镜头</option>}
        {cameras.map((item, i) => <option key={item.id} value={item.id}>{i + 1} · {item.name}</option>)}
      </select>
      {camera && onEnter && <button type="button" disabled={pending} aria-label="展开此镜头" title="在此镜头内编辑"
        onClick={() => onEnter(camera.id)}><Expand /><span>展开</span></button>}
      <button type="button" disabled={pending} aria-label="当前视口存为镜头" title="当前视口存为镜头"
        onClick={() => void create(capture())}><Camera /><span>存为镜头</span></button>
      <button type="button" disabled={pending} aria-label="框选取景" aria-pressed={drawing} title="在画布上框选新镜头"
        onClick={() => { setDrawing(!drawing); layer.current?.focus({ preventScroll: true }) }}><ScanLine /><span>框选</span></button>
      {camera && <button type="button" disabled={pending} aria-label="用当前视口更新镜头"
        title={camera.blockId ? '改为固定取景，使用当前视口' : '用当前视口更新镜头'}
        onClick={() => void update(capture())}><RefreshCw /><span>更新</span></button>}
      <label title="固定取景或跟随放置"><Focus />
        <select aria-label="取景跟随目标" value={camera?.blockId ?? ''} disabled={pending}
          onChange={e => {
            setDrawing(false)
            if (e.target.value) void update({ blockId: e.target.value })
            else if (area) void update({ viewport: area })
          }}>
          <option value="">{camera ? '固定取景' : '跟随放置'}</option>
          {blocks.map(b => <option key={b.id} value={b.id}>{'跟随 · ' + (b.name || b.path) + (visible.includes(b) ? '' : '（隐藏）')}</option>)}
        </select>
      </label>
      <label title="适配画布"><Scan />
        <select aria-label="取景视野" value="" onChange={e => viewPreset(e.target.value)}>
          <option value="" disabled>适配</option>
          <option value="page">整页</option>
          <option value="visible">可见内容</option>
          <option value="all">全部内容与镜头</option>
          <option value="chosen" disabled={!selected}>选区</option>
          <option value="camera" disabled={!area}>当前镜头</option>
        </select>
      </label>
      <button type="button" title={route ? '显示路线 · ' + route.name : '显示镜头路径，仅供编辑'} aria-label="显示镜头路径" aria-pressed={paths}
        onClick={() => setPaths(!paths)}><Route /><span>路径</span></button>
    </div>, tools)}
  </>
}
