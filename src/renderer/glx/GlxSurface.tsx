import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import {
  AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd, AlignHorizontalJustifyStart,
  AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart,
  BringToFront, Group, Hand, Minus, MousePointer2, Plus, Scan, SendToBack, SquarePen, Trash2, Ungroup,
} from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import './GlxSurface.css'

type Block = ProjectData['canvas']['blocks'][number]
type Page = ProjectData['deck']['pages'][number]
type Frame = Block['frame']
type Rect = Omit<Frame, 'z'>
type Point = Pick<Frame, 'x' | 'y'>
type Operations = ProjectEditInput['operations']
export type OpenPoint = Point & { blockId?: string; width?: number; height?: number; cell?: string; paragraph?: number; shapeId?: string; page?: number }
type ScreenPoint = Pick<PointerEvent, 'clientX' | 'clientY'>
export type GlxSurfaceEmpty = (last?: ScreenPoint, finished?: boolean) => void

export interface GlxSurfaceProps {
  project: ProjectData
  pageId: string
  selected: string[]
  onSelect: (ids: string[]) => void
  onEdit: (operations: Operations) => Promise<void>
  onOpen: (path: string, point?: OpenPoint) => void
  onOriginalPointer?: (event: PointerEvent<HTMLDivElement>, path: string, point: OpenPoint, empty: GlxSurfaceEmpty) => boolean
  onOriginalDoubleClick?: (event: MouseEvent<HTMLDivElement>, path: string, point: OpenPoint) => boolean
  renderFile: (path: string, blockId?: string) => ReactNode
  cameraId?: string
  stateId?: string | null
  preview: boolean
  readOnly?: boolean
  onError: (message: string) => void
}

const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
const alignments = [
  ['左对齐', AlignHorizontalJustifyStart, 'x', 0], ['水平居中', AlignHorizontalJustifyCenter, 'x', .5],
  ['右对齐', AlignHorizontalJustifyEnd, 'x', 1], ['顶对齐', AlignVerticalJustifyStart, 'y', 0],
  ['垂直居中', AlignVerticalJustifyCenter, 'y', .5], ['底对齐', AlignVerticalJustifyEnd, 'y', 1],
] as const

function bounds(items: Block[]): Rect {
  const frames = items.map(b => b.frame)
  const x = Math.min(...frames.map(f => f.x)), y = Math.min(...frames.map(f => f.y))
  return { x, y, w: Math.max(...frames.map(f => f.x + f.w)) - x, h: Math.max(...frames.map(f => f.y + f.h)) - y }
}

function alignment(items: Block[], page: Rect, axis: 'x' | 'y', amount: number) {
  // Align groups by their outer edges, preserving every member's local offset.
  const units = new Map<string | Block, Block[]>()
  for (const block of items) {
    const key = block.groupId ?? block
    if (!units.has(key)) units.set(key, [])
    units.get(key)!.push(block)
  }
  const anchor = (f: Rect) => f[axis] + amount * (axis === 'x' ? f.w : f.h)
  const target = anchor(units.size > 1 ? bounds(items) : page)
  const result = new Map<string, Frame>()
  for (const members of units.values()) {
    const distance = target - anchor(bounds(members))
    for (const { id, frame } of members) result.set(id, { ...frame, [axis]: frame[axis] + distance })
  }
  return result
}

function moveLayer(blocks: Block[], chosen: Block[], front: boolean) {
  const layers = [...blocks].sort((a, b) => a.frame.z - b.frame.z)
  const picked = layers.filter(b => chosen.includes(b)), others = layers.filter(b => !chosen.includes(b))
  const next = front ? [...others, ...picked] : [...picked, ...others]
  const result = new Map<string, Frame>()
  if (next.some((b, i) => b !== layers[i])) {
    // Keep the bottom layer above the page's background iframe, also in the offline reader.
    next.forEach((b, z) => result.set(b.id, { ...b.frame, z }))
  }
  return result
}

function changes(blocks: Block[], frames: Map<string, Frame>) {
  const operations: Operations = []
  for (const { id: blockId, frame } of blocks) {
    const next = frames.get(blockId)
    if (!next) continue
    const { x, y, w, h, z } = next
    if (x !== frame.x || y !== frame.y || z !== frame.z)
      operations.push({ op: 'block.move', blockId, x, y, ...(z !== frame.z && { z }) })
    if (w !== frame.w || h !== frame.h) operations.push({ op: 'block.resize', blockId, w, h })
  }
  return operations
}

function transform(items: Block[], offset: Point, edge?: string) {
  const result = new Map<string, Frame>()
  if (!edge) {
    for (const { id, frame } of items) result.set(id, { ...frame, x: frame.x + offset.x, y: frame.y + offset.y })
    return result
  }
  const rect = bounds(items)
  const w = edge.includes('w') ? Math.max(1, rect.w - offset.x) : edge.includes('e') ? Math.max(1, rect.w + offset.x) : rect.w
  const h = edge.includes('n') ? Math.max(1, rect.h - offset.y) : edge.includes('s') ? Math.max(1, rect.h + offset.y) : rect.h
  const sx = w / rect.w, sy = h / rect.h
  const x = rect.x + (edge.includes('w') ? rect.w - w : 0)
  const y = rect.y + (edge.includes('n') ? rect.h - h : 0)
  for (const { id, frame } of items) {
    result.set(id, { x: sx === 1 ? frame.x : x + (frame.x - rect.x) * sx,
      y: sy === 1 ? frame.y : y + (frame.y - rect.y) * sy, w: frame.w * sx, h: frame.h * sy, z: frame.z })
  }
  return result
}

const origin = { x: 0, y: 0 }
const box = (r: Rect) => ({ left: r.x, top: r.y, width: r.w, height: r.h })
const contains = (a: Rect, b: Rect) => a.x <= b.x && a.y <= b.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h
const ids = (blocks: Block[]) => blocks.map(b => b.id)
const html = (path: string) => /\.html?$/i.test(path)

// A placement that is entirely under another frame cannot be reached on the canvas.
// It remains available through the inspector. Equal z follows DOM order.
function enclosed(visible: Block[], rect: Rect) {
  const layers = [...visible].sort((a, b) => a.frame.z - b.frame.z)
  return layers.filter((b, i) => contains(rect, b.frame) &&
    !layers.some((other, j) => j > i && contains(other.frame, b.frame)))
}

type Gesture = { id: number; start: Point; moved: boolean } & (
  | { kind: 'pan'; pan: Point }
  | { kind: 'box'; anchor: Point; keep: string[] }
  | { kind: 'transform'; items: Block[]; edge?: string; edit: GlxSurfaceProps['onEdit'] }
)

export function GlxSurface(props: GlxSurfaceProps) {
  const page = props.project.deck.pages.find(p => p.id === props.pageId)
  return page ? <SurfacePage key={page.id} {...props} page={page} /> : null
}

function SurfacePage({ page, project, selected, preview, readOnly, cameraId, stateId, onEdit, onSelect, onOpen,
  onOriginalPointer, onOriginalDoubleClick, onError, renderFile }:
  GlxSurfaceProps & { page: Page }) {
  const viewport = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const waiting = useRef<GlxSurfaceEmpty | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [manualZoom, setManualZoom] = useState<number>()
  const [pan, setPan] = useState(origin)
  const [hand, setHand] = useState(false)
  const [marquee, setMarquee] = useState<Rect>()
  const [draft, setDraft] = useState<Map<string, Frame>>()
  const [pending, setPending] = useState(false)
  const { canvas } = project
  const pageRect = { ...origin, w: page.width, h: page.height }
  const blocks = canvas.blocks.filter(b => b.pageId === page.id)
  const state = canvas.states.find(s => s.pageId === page.id && (stateId !== undefined ? s.id === stateId : preview && s.initial))
  const visible = blocks.filter(b => !state?.visibleBlockIds || state.visibleBlockIds.includes(b.id))
  const camera = canvas.cameras.find(c => c.id === cameraId && c.pageId === page.id)
  const focus = camera?.viewport ?? visible.find(b => b.id === camera?.blockId)?.frame
  const target = focus ?? pageRect
  const margin = focus ? 0 : 24
  const fit = Math.min(Math.max(1, size.w - margin * 2) / target.w, Math.max(1, size.h - margin * 2) / target.h)
  const zoom = manualZoom ?? fit
  const left = (size.w - target.w * zoom) / 2 - target.x * zoom + pan.x
  const top = (size.h - target.h * zoom) / 2 - target.y * zoom + pan.y
  const chosen = visible.filter(b => selected.includes(b.id))
  const groups = [...new Set(chosen.flatMap(b => b.groupId ? [b.groupId] : []))]
  const inOneGroup = groups.length === 1 && chosen.every(b => b.groupId)
  const siblings = inOneGroup ? visible.filter(b => b.groupId === groups[0]) : []
  const insideGroup = siblings.length > chosen.length
  const chosenFrames = chosen.map(b => draft?.has(b.id) ? { ...b, frame: draft.get(b.id)! } : b)
  const selection = chosenFrames.length ? bounds(chosenFrames) : undefined
  // Pointer motion only changes geometry. Don't recreate iframes or media as we drag.
  const views = useMemo(() => ({
    page: renderFile(page.path),
    blocks: new Map(canvas.blocks.filter(b => b.pageId === page.id).map(b => [b.id, renderFile(b.path, b.id)])),
  }), [page.path, page.id, canvas.blocks, renderFile])

  useLayoutEffect(() => {
    const el = viewport.current!
    const measure = () => {
      if (el.clientWidth && el.clientHeight) setSize({ w: el.clientWidth, h: el.clientHeight })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  function reset() {
    setManualZoom(undefined)
    setPan(origin)
  }
  function cancel() {
    waiting.current = null
    const id = gesture.current?.id
    gesture.current = null
    if (id !== undefined && viewport.current?.hasPointerCapture(id)) viewport.current.releasePointerCapture(id)
    setDraft(undefined)
    setMarquee(undefined)
  }
  useLayoutEffect(reset, [cameraId])
  useLayoutEffect(() => {
    cancel()
    setHand(false)
  }, [cameraId, stateId, preview, readOnly])

  function scaleBy(factor: number) {
    const next = Math.max(Math.min(.05, fit), Math.min(Math.max(8, fit), zoom * factor))
    setManualZoom(next)
    setPan({ x: pan.x * next / zoom, y: pan.y * next / zoom })
  }

  async function commit(operations: Operations, edit = onEdit) {
    if (preview || pending || !operations.length) { setDraft(undefined); return }
    setPending(true)
    try { await edit(operations) }
    catch (error) { onError(error instanceof Error ? error.message : '画布更改未能提交') }
    finally { setPending(false); setDraft(undefined) }
  }

  function point(event: ScreenPoint) {
    const rect = viewport.current!.getBoundingClientRect()
    return { x: (event.clientX - rect.left - left) / zoom, y: (event.clientY - rect.top - top) / zoom }
  }

  function locate(p: Point) {
    const hit = { ...p, w: 0, h: 0 }
    const block = [...visible].sort((a, b) => a.frame.z - b.frame.z).reverse().find(b => contains(b.frame, hit))
    const rect = block?.frame ?? pageRect
    if (!contains(rect, hit)) return
    const info: OpenPoint = { x: (p.x - rect.x) / rect.w, y: (p.y - rect.y) / rect.h, width: rect.w, height: rect.h,
      ...(block && { blockId: block.id }) }
    const path = block?.path ?? page.path
    const edge = block && Math.min(p.x - rect.x, p.y - rect.y, rect.x + rect.w - p.x, rect.y + rect.h - p.y)
      < Math.min(5 / zoom, rect.w / 5, rect.h / 5)
    return { path, info, inside: html(path) && !edge }
  }

  function unavailable({ blockId }: OpenPoint) {
    const owner = blockId ? '.glx-surface-block[data-block-id="' + CSS.escape(blockId) + '"]' : '.glx-surface-page'
    const frame = viewport.current?.querySelector<HTMLIFrameElement>(owner + ' > .glx-surface-original iframe')
    return frame?.dataset.stale === 'true' || frame?.dataset.syncing === 'true'
  }

  function isControl(event: MouseEvent<HTMLDivElement>) {
    const node = event.target as Element
    return !event.currentTarget.contains(node) || node.closest('input,textarea,select,button,[contenteditable]:not([contenteditable=false])')
  }

  function openAt(event: MouseEvent<HTMLDivElement>) {
    if (preview || readOnly || hand || pending || isControl(event) ||
      event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return
    const hit = locate(point(event))
    if (!hit || unavailable(hit.info)) return
    if (hit.inside && onOriginalDoubleClick?.(event, hit.path, hit.info)) return
    onOpen(hit.path, hit.info)
  }

  function down(event: PointerEvent<HTMLDivElement>) {
    if (preview || pending || gesture.current || isControl(event) || (event.button !== 0 && event.button !== 1)) return
    waiting.current = null
    const view = event.currentTarget
    const start = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, moved: false }
    const element = event.target as HTMLElement
    const edge = element.dataset.resize
    const moveSelection = element.hasAttribute('data-move-selection')
    const blockId = element.closest<HTMLElement>('[data-block-id]')?.dataset.blockId
    const additive = event.shiftKey || event.ctrlKey || event.metaKey
    const panning = hand || event.button === 1
    const anchor = point(event)
    const boxStart = () => {
      gesture.current = { ...start, kind: 'box', anchor, keep: additive ? selected : [] }
    }
    if (!panning && !additive && !event.altKey && !edge && !moveSelection && !readOnly && onOriginalPointer) {
      const hit = locate(anchor)
      if (hit?.inside) {
        if (unavailable(hit.info)) return
        // The iframe owns capture until it reports empty space. The mouse may already be up.
        const empty: GlxSurfaceEmpty = (last, finished = false) => {
          if (waiting.current !== empty || viewport.current !== view) return
          waiting.current = null
          view.focus({ preventScroll: true })
          boxStart()
          track({ clientX: last?.clientX ?? start.start.x, clientY: last?.clientY ?? start.start.y, pointerId: start.id }, finished)
        }
        waiting.current = empty
        if (onOriginalPointer(event, hit.path, hit.info, empty)) {
          if (selected.length) onSelect([])
          return
        }
        waiting.current = null
      }
    }
    event.preventDefault()
    view.focus({ preventScroll: true })
    view.setPointerCapture(event.pointerId)
    if (panning) {
      gesture.current = { ...start, kind: 'pan', pan }
      return
    }
    if (!edge && !blockId && !moveSelection) {
      if (!readOnly) boxStart()
      if (!additive && selected.length) onSelect([])
      return
    }
    let items = chosen
    if (blockId) {
      const member = visible.find(b => b.id === blockId)
      if (!member) return
      if (additive && chosen.includes(member)) {
        onSelect(ids(chosen.filter(b => b !== member)))
        return
      }
      if (!chosen.includes(member) || (member.groupId && chosen.length > 1)) {
        items = additive ? [...chosen, member] : [member]
        onSelect(ids(items))
      }
    }
    if (!readOnly && items.length) gesture.current = { ...start, kind: 'transform', items, edge, edit: onEdit }
  }

  function track(event: ScreenPoint & { pointerId: number }, finish: boolean) {
    const action = gesture.current
    if (!action || event.pointerId !== action.id) return
    const dx = event.clientX - action.start.x, dy = event.clientY - action.start.y
    if (finish) gesture.current = null
    if (!action.moved && Math.hypot(dx, dy) < 3) return
    action.moved = true
    if (action.kind === 'pan') {
      setPan({ x: action.pan.x + dx, y: action.pan.y + dy })
    } else if (action.kind === 'box') {
      const { x, y } = action.anchor
      const rect = { x: x + Math.min(dx, 0) / zoom, y: y + Math.min(dy, 0) / zoom, w: Math.abs(dx) / zoom, h: Math.abs(dy) / zoom }
      setMarquee(finish ? undefined : rect)
      if (finish) onSelect([...new Set([...action.keep, ...ids(enclosed(visible, rect))])])
    } else {
      const frames = transform(action.items, { x: dx / zoom, y: dy / zoom }, action.edge)
      setDraft(frames)
      // Bind the transaction to the revision seen at pointer-down, including a concurrent model update.
      if (finish) void commit(changes(action.items, frames), action.edit)
    }
  }

  const canGroup = chosen.length > 1 && !inOneGroup
  function group() {
    if (canGroup) void commit([{ op: 'block.group', groupId: crypto.randomUUID(), blockIds: ids(chosen) }])
  }
  function ungroup() { void commit(groups.map(groupId => ({ op: 'block.ungroup', groupId, pageId: page.id }))) }
  function remove() { void commit(chosen.map(b => ({ op: 'block.remove', blockId: b.id }))) }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (preview || event.target !== event.currentTarget || event.altKey || event.nativeEvent.isComposing) return
    const key = event.key.toLowerCase()
    const modified = event.ctrlKey || event.metaKey
    const step = event.shiftKey ? 10 : 1
    if (key === 'escape') {
      if (gesture.current) cancel()
      else if (hand) setHand(false)
      else if (insideGroup) onSelect(ids(siblings))
      else onSelect([])
    } else if (pending || gesture.current) return
    else if (modified && key === 'a') onSelect(ids(visible))
    else if (readOnly) return
    else if (modified && key === 'g') event.shiftKey ? ungroup() : group()
    else if (modified || !selection) return
    else if (key === 'delete' || key === 'backspace') remove()
    else if (key === 'enter' && chosen.length === 1) onOpen(chosen[0].path)
    else if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key)) {
      void commit(changes(chosen, transform(chosen, {
        x: key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0,
        y: key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0,
      })))
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  function button(label: string, icon: ReactNode, run: () => void, disabled = false, pressed?: boolean) {
    return <button type="button" key={label} title={label} aria-label={label} aria-pressed={pressed}
      disabled={disabled || pending} onClick={() => { run(); viewport.current?.focus({ preventScroll: true }) }}>{icon}</button>
  }
  // Live HTML manages focus on its iframe, leaving an adjacent refresh control accessible.
  const innerEdit = (path: string) => !!onOriginalPointer && html(path) && typeof project.files[path] === 'string'
  return <div className="glx-surface" data-preview={preview} data-hand={hand} data-readonly={readOnly}>
    <div className="glx-surface-viewport" ref={viewport} tabIndex={preview ? -1 : 0} role="region" aria-label="自由画布"
      onPointerDown={down} onPointerMove={event => track(event, false)} onPointerUp={event => track(event, true)}
      onPointerCancel={cancel} onLostPointerCapture={event => { if (gesture.current?.id === event.pointerId) cancel() }}
      onDoubleClick={openAt} onKeyDown={keyboard}>
      <div className="glx-surface-world" style={{ transform: `translate(${left}px, ${top}px) scale(${zoom})` }}>
        <div className="glx-surface-page" data-page-id={page.id}
          style={{ width: page.width, height: page.height, overflow: preview && !focus ? 'hidden' : 'visible' }}>
          <div className="glx-surface-original" inert={!preview && !innerEdit(page.path)}>{views.page}</div>
          {blocks.map(b => {
            const frame = draft?.get(b.id) ?? b.frame
            return <div key={b.id} className="glx-surface-block" data-block-id={b.id} data-selected={chosen.includes(b)}
              data-inner-edit={innerEdit(b.path)}
              style={{ ...box(frame), zIndex: frame.z }} hidden={!visible.includes(b)}>
              <div className="glx-surface-original" inert={!preview && !innerEdit(b.path)}>{views.blocks.get(b.id)}</div>
            </div>
          })}
        </div>
      </div>
      {!preview && selection && <div className="glx-surface-selection" style={{ left: left + selection.x * zoom,
        top: top + selection.y * zoom, width: selection.w * zoom, height: selection.h * zoom }}>
        {!hand && !readOnly && ['n', 's', 'w', 'e'].map(edge =>
          <span key={'move-' + edge} data-move-selection={edge} title={chosen.length > 1 ? '拖动选框一起移动' : '拖动外框移动整件'} />)}
        {!hand && !readOnly && handles.map(edge => <span key={edge} data-resize={edge} style={{
          left: edge.includes('w') ? 0 : edge.includes('e') ? '100%' : '50%',
          top: edge.includes('n') ? 0 : edge.includes('s') ? '100%' : '50%', cursor: edge + '-resize',
        }} />)}
      </div>}
      {marquee && <div className="glx-surface-marquee" style={{ left: left + marquee.x * zoom,
        top: top + marquee.y * zoom, width: marquee.w * zoom, height: marquee.h * zoom }} />}
    </div>
    <div role="group" aria-label="画布工具" className="glx-surface-tools">
      {!preview && <>
        {button('选择', <MousePointer2 />, () => setHand(false), false, !hand)}
        {button('平移画布', <Hand />, () => setHand(!hand), false, hand)}
        <i />
        {readOnly ? <span role="status">生成中 · 只读预览</span> : selection ? <>
          {insideGroup && <button type="button" title="选择整组 (Esc)" disabled={pending}
            onClick={() => { onSelect(ids(siblings)); viewport.current?.focus({ preventScroll: true }) }}>选择整组 · Esc</button>}
          {chosen.length === 1 && button('编辑原件', <SquarePen />, () => onOpen(chosen[0].path))}
          {alignments.map(([label, Icon, axis, amount]) => button(label, <Icon />,
            () => void commit(changes(chosen, alignment(chosen, pageRect, axis, amount)))))}
          <i />
          {button('置于顶层', <BringToFront />, () => void commit(changes(blocks, moveLayer(blocks, chosen, true))))}
          {button('置于底层', <SendToBack />, () => void commit(changes(blocks, moveLayer(blocks, chosen, false))))}
          {canGroup && button('组合', <Group />, group)}
          {groups.length > 0 && button('取消组合', <Ungroup />, ungroup)}
          {button('移出画布', <Trash2 />, remove)}
        </> : <span>{onOriginalPointer ? '双击改字 · 拖边缘移动整件 · 空白处框选' : '拖动框选 · 双击编辑原件'}</span>}
      </>}
      <span className="glx-surface-size">{Math.round(selection && !preview ? selection.w : target.w)} × {Math.round(selection && !preview ? selection.h : target.h)}</span>
      <i />
      {button('缩小', <Minus />, () => scaleBy(.8))}
      {button('实际大小', Math.round(zoom * 100) + '%', () => { setManualZoom(1); setPan(origin) })}
      {button('放大', <Plus />, () => scaleBy(1.25))}
      {button('适应窗口', <Scan />, reset)}
    </div>
  </div>
}
