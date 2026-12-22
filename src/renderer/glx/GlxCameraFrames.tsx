import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Camera, Check, Focus, RefreshCw, Route, Scan, ScanLine } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { resize, visualFrame } from './glxSurfaceGeometry'
import type { GlxSurfaceProps, GlxViewport } from './GlxSurface'
import './GlxCameraFrames.css'

type Lens = ProjectData['canvas']['cameras'][number]
type Block = ProjectData['canvas']['blocks'][number]
type Rect = NonNullable<Lens['viewport']>
type Size = Pick<Rect, 'w' | 'h'>
type Point = Pick<Rect, 'x' | 'y'>
type Screen = Size & { left: number; top: number; zoom: number }
type Edit = GlxSurfaceProps['onEdit']
export const newCameraTiming = { seconds: .4, easing: 'ease-in-out' } as const
type Drag = {
  pointerId: number; start: Point; box: Rect; id?: string; edge?: string; edit: Edit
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
  fit: (rect: Rect) => void
  exit: () => void
}

export function lensRect(lens: Lens | undefined, blocks: Block[]): Rect | undefined {
  if (!lens || lens.viewport) return lens?.viewport
  const block = blocks.find(item => item.id === lens.blockId)
  if (!block) return
  const { x, y, w, h } = visualFrame(block)
  return { x, y, w, h }
}

export function fitLens(target: Rect, rect: Rect, size: Size): GlxViewport {
  const zoom = Math.min(Math.max(1, size.w - 76) / rect.w, Math.max(1, size.h - 76) / rect.h)
  return { zoom, pan: {
    x: (target.x + target.w / 2 - rect.x - rect.w / 2) * zoom,
    y: (target.y + target.h / 2 - rect.y - rect.h / 2) * zoom,
  } }
}

function enclosing(rects: Rect[]): Rect {
  const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y))
  return { x, y, w: Math.max(...rects.map(r => r.x + r.w)) - x, h: Math.max(...rects.map(r => r.y + r.h)) - y }
}
const edges = ['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se']
const sides = ['n', 's', 'w', 'e']

export function GlxCameraFrames({ tools, page, selected, visible, blocks, cameras, screen, hand,
  initialId, save, onEdit, fit, exit, pending }: Props) {
  const [current, select] = useState(initialId)
  const [paths, setPaths] = useState(true)
  const [drawing, setDrawing] = useState(false)
  const [draft, setDraft] = useState<Rect>()
  const layer = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const { left, top, zoom } = screen
  const camera = cameras.find(c => c.id === current) ?? cameras[0]
  const area = lensRect(camera, blocks)
  const place = (r: Rect) => ({ left: left + r.x * zoom, top: top + r.y * zoom, width: r.w * zoom, height: r.h * zoom })
  const capture = () => ({ x: -left / zoom, y: -top / zoom, w: screen.w / zoom, h: screen.h / zoom })
  const frames = cameras.flatMap((item, i) => {
    const rect = draft && !drawing && current === item.id ? draft : lensRect(item, blocks)
    return rect ? [{ item, index: i + 1, rect, box: place(rect) }] : []
  })

  function cancel() {
    const id = drag.current?.pointerId
    drag.current = null
    if (id !== undefined && layer.current?.hasPointerCapture(id)) layer.current.releasePointerCapture(id)
    setDraft(undefined)
  }
  useLayoutEffect(() => { if (drag.current) cancel() }, [blocks, cameras, screen.w, screen.h, zoom])
  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    if (drag.current || drawing) { cancel(); setDrawing(false) }
    else exit()
  }
  async function create(target: { viewport: Rect } | { blockId: string }, edit = onEdit) {
    const id = crypto.randomUUID()
    let i = cameras.length + 1
    while (cameras.some(item => item.name === '镜头 ' + i)) i++
    const next = { ...target, pageId: page.id, id, name: '镜头 ' + i, ...newCameraTiming }
    if (await save([{ op: 'camera.add', camera: next }], edit)) {
      select(id)
      setDrawing(false)
    }
  }
  function update(patch: { viewport: Rect } | { blockId: string }, id = camera?.id, edit = onEdit) {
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
    if (!drawing && frame) {
      select(frame.item.id)
      if (frame.item.blockId) return
    }
    const bounds = host.getBoundingClientRect()
    const x = (event.clientX - bounds.left - left) / zoom, y = (event.clientY - bounds.top - top) / zoom
    const box = !drawing && frame ? frame.rect : { x, y, w: 0, h: 0 }
    drag.current = { start: { x: event.clientX, y: event.clientY }, box, edit: onEdit,
      id: drawing ? undefined : id, edge: node.dataset.cameraResize, pointerId: event.pointerId }
    host.setPointerCapture(event.pointerId)
  }
  function move(event: PointerEvent, end = false) {
    const action = drag.current
    if (!action || action.pointerId !== event.pointerId) return
    event.stopPropagation()
    const { start, box, edge, id, edit } = action
    const dx = (event.clientX - start.x) / zoom, dy = (event.clientY - start.y) / zoom
    if (Math.hypot(dx, dy) * zoom < 2) {
      if (end) cancel()
      else setDraft(undefined)
      return
    }
    const next = !id
      ? { x: box.x + Math.min(dx, 0), y: box.y + Math.min(dy, 0), w: Math.abs(dx), h: Math.abs(dy) }
      : edge ? resize(box, { x: dx, y: dy }, edge, 0, event.shiftKey)
      : { ...box, x: box.x + dx, y: box.y + dy }
    setDraft(next)
    if (!end) return
    drag.current = null
    if (!id && Math.min(next.w, next.h) * zoom < 5) { setDraft(undefined); return }
    const write = id ? update({ viewport: next }, id, edit) : create({ viewport: next }, edit)
    void write.finally(() => setDraft(undefined))
  }

  function viewPreset(mode: string) {
    const pageRect = { x: 0, y: 0, w: page.w, h: page.h }
    if (mode === 'page') fit(pageRect)
    if (mode === 'visible') fit(enclosing([pageRect, ...visible.map(visualFrame)]))
    if (mode === 'all') fit(enclosing([pageRect, ...blocks.map(visualFrame), ...frames.map(frame => frame.rect)]))
    if (mode === 'chosen' && selected) fit(selected)
    if (mode === 'camera' && area) fit(area)
  }

  return <>
    <div className="glx-camera-layer" ref={layer} tabIndex={-1} data-draw={drawing && !hand} data-hand={hand}
      onPointerDown={down} onPointerMove={event => move(event)} onPointerUp={event => move(event, true)}
      onPointerCancel={cancel} onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) cancel() }}
      onKeyDown={escape}>
      {paths && frames.length > 1 && <svg className="glx-camera-route" aria-hidden="true">
        <polyline points={frames.map(({ box: b }) => [b.left + b.width / 2, b.top + b.height / 2].join(',')).join(' ')} />
        {frames.map(({ item, box: b }) => <circle key={item.id} cx={b.left + b.width / 2} cy={b.top + b.height / 2} r={4} />)}
      </svg>}
      {frames.map(({ item, index, box }) => {
        const active = item.id === camera?.id
        if (!active && !paths) return null
        const free = !item.blockId
        return <div key={item.id} className="glx-camera-frame" style={box} data-camera-id={item.id}
          data-active={active} data-fixed={free}>
          <span className="glx-camera-label" title={item.name + (free ? ' · 拖动取景框' : ' · 跟随放置')}
            style={{ top: box.top > 29 ? -26 : 8, left: Math.max(8, 6 - box.left),
              maxWidth: Math.max(32, Math.min(186, box.width - 16)) }}>
            {index}　{item.name}{item.initial && ' · 首镜头'}{!free && ' · 跟随'}
          </span>
          {active && free && sides.map(side => <i key={side} data-camera-move={side} />)}
          {active && free && edges.map(edge => <span key={edge} data-camera-resize={edge} style={{
            left: edge.includes('w') ? 0 : edge.includes('e') ? '100%' : '50%',
            top: edge.includes('n') ? 0 : edge.includes('s') ? '100%' : '50%', cursor: edge + '-resize',
          }} />)}
        </div>
      })}
      {draft && drawing && <div className="glx-camera-drawing" style={place(draft)} />}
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
          if (rect) fit(rect)
        }}>
        {!camera && <option value="">尚无镜头</option>}
        {cameras.map((item, i) => <option key={item.id} value={item.id}>{i + 1} · {item.name}</option>)}
      </select>
      <button type="button" disabled={pending} aria-label="当前视口存为镜头" title="当前视口存为镜头"
        onClick={() => void create({ viewport: capture() })}><Camera /><span>存为镜头</span></button>
      <button type="button" disabled={pending} aria-label="框选取景" aria-pressed={drawing} title="在画布上框选新镜头"
        onClick={() => { setDrawing(!drawing); layer.current?.focus({ preventScroll: true }) }}><ScanLine /><span>框选</span></button>
      {camera && <button type="button" disabled={pending} aria-label="用当前视口更新镜头"
        title={camera.blockId ? '改为固定取景，使用当前视口' : '用当前视口更新镜头'}
        onClick={() => void update({ viewport: capture() })}><RefreshCw /><span>更新</span></button>}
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
      <button type="button" title="显示镜头路径，仅供编辑" aria-label="显示镜头路径" aria-pressed={paths}
        onClick={() => setPaths(!paths)}><Route /><span>路径</span></button>
    </div>, tools)}
  </>
}
