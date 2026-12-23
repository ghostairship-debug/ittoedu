import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import {
  AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd, AlignHorizontalJustifyStart,
  AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart,
  AlignHorizontalSpaceBetween, AlignVerticalSpaceBetween, ArrowDown, ArrowUp, BringToFront, ChevronLeft, Copy, Ellipsis,
  EyeOff, Focus, Group, Hand, Lock, Minus, MousePointer2, MousePointerClick, Play, Plus, RotateCw, Scan, SendToBack, Sparkles,
  SquarePen, Trash2, Ungroup,
} from 'lucide-react'
import { backgroundForPage, blockVisibleForReader, blocksForPage, cameraRoute, canDropPlacement, initialCamera, type ProjectData } from '../../core/v2/guolingProject'
import { glxViewTransition } from '../../shared/workbench/glxViewTransition'
import { glxViewProjection } from '../../shared/workbench/glxViewProjection'
import { duplicatePlacements, followAnchors } from '../../core/v2/placementCopies'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { useImageHit, useProjectBackground } from './glxSurfaceImages'
import { blockScale } from '../../shared/workbench/glxBlockDisplay'
import { canClickPlacement } from '../../shared/workbench/glxPlacementAction'
import { fitLens, GlxCameraFrames, lensRect } from './GlxCameraFrames'
import { inScene, pageScene } from './useGlxScene'
import {
  alignBlocks, bounds, changes, distributeBlocks, dragBlocks, fromScreen, localPoint, moveLayers, projectedBlock,
  rotate, screenRect, toScreen, translate, turn,
  units, visualBounds, visualFrame, type Guide,
} from './glxSurfaceGeometry'
import './GlxSurface.css'

type Block = ProjectData['canvas']['blocks'][number]
type Page = ProjectData['deck']['pages'][number]
type Frame = Block['frame']
type Rect = Omit<Frame, 'z'>
type Point = Pick<Frame, 'x' | 'y'>
type Operations = ProjectEditInput['operations']
export type OpenPoint = Point & { blockId?: string; width?: number; height?: number; cell?: string; sheet?: string; paragraph?: number; shapeId?: string; page?: number }
type ScreenPoint = Pick<PointerEvent, 'clientX' | 'clientY'>
export type GlxSurfaceEmpty = (last?: ScreenPoint, finished?: boolean) => void

export type GlxViewport = { zoom?: number; pan: Point }

export interface GlxSurfaceProps {
  project: ProjectData
  pageId: string
  selected: string[]
  onSelect: (ids: string[], point?: OpenPoint) => void
  onEdit: (operations: Operations) => Promise<void>
  onOpen: (path: string, point?: OpenPoint) => void
  onOriginalPointer?: (event: PointerEvent<HTMLDivElement>, path: string, point: OpenPoint, empty: GlxSurfaceEmpty) => boolean
  onOriginalDoubleClick?: (event: MouseEvent<HTMLDivElement>, path: string, point: OpenPoint) => boolean
  onOriginalHover?: (event: PointerEvent<HTMLDivElement>, path: string, point: OpenPoint) => void
  onOriginalLeave?: () => void
  onOriginalWheel?: (event: WheelEvent, path: string, point: OpenPoint, fallback: () => void) => boolean
  viewportStore?: Map<string, GlxViewport>
  backgroundUrl?: string
  onAsk?: (ids: string[]) => void
  onBehavior?: (id: string, mode: 'action' | 'animation') => void
  onContextInsert?: (point: Point & ScreenPoint) => void
  onCamera?: (id?: string) => void
  routeId?: string
  hiddenBlockIds?: string[]
  shownBlockIds?: string[]
  renderFile: (path: string, blockId?: string, visible?: boolean) => ReactNode
  cameraId?: string
  frameCamera?: { id?: string }
  stateId?: string | null
  showAllLayers?: boolean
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

const origin = { x: 0, y: 0 }
const box = (r: Rect) => ({ left: r.x, top: r.y, width: r.w, height: r.h })
const contains = (a: Rect, b: Rect) => a.x <= b.x && a.y <= b.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h
const ids = (blocks: Block[]) => blocks.map(b => b.id)
const html = (path: string) => /\.html?$/i.test(path)
const blockName = (b: Block) => b.name || b.path + ' · ' + b.id

// A placement that is entirely under another frame cannot be reached on the canvas.
// It remains available through the inspector. Equal z follows DOM order.
function enclosed(visible: Block[], rect: Rect) {
  return visible.filter((b, i) => !b.locked && (b.opacity !== 0 || b.onClick || b.outlets?.length) && contains(rect, visualFrame(b)) &&
    !visible.some((other, j) => j > i && !other.rotation && other.opacity !== 0 && contains(other.frame, visualFrame(b))))
}

type Gesture = { id: number; start: Point; moved: boolean } & (
  | { kind: 'pan'; pan: Point }
  | { kind: 'box'; anchor: Point; keep: string[] }
  | { kind: 'transform'; items: Block[]; moving?: Set<string>; edge?: string; toggle?: string; edit: GlxSurfaceProps['onEdit'] }
)

export function GlxSurface(props: GlxSurfaceProps) {
  const local = useRef(new Map<string, GlxViewport>())
  const page = props.project.deck.pages.find(p => p.id === props.pageId)
  return page ? <SurfacePage key={page.id} {...props} store={props.viewportStore ?? local.current} page={page} /> : null
}

function SurfacePage({ page, project, selected, preview, readOnly, cameraId, frameCamera, stateId, showAllLayers, onEdit, onSelect, onOpen,
  onOriginalPointer, onOriginalDoubleClick, onOriginalHover, onOriginalLeave, onOriginalWheel,
  onAsk, onBehavior, onContextInsert, onCamera, routeId, hiddenBlockIds, shownBlockIds, onError, renderFile, store, backgroundUrl }:
  GlxSurfaceProps & { page: Page; store: Map<string, GlxViewport> }) {
  const viewport = useRef<HTMLDivElement>(null)
  const world = useRef<HTMLDivElement>(null)
  const previous = useRef<{ transform: string; camera?: string; preview: boolean } | undefined>(undefined)
  const transition = useRef<Animation | undefined>(undefined)
  const gesture = useRef<Gesture | null>(null)
  const waiting = useRef<GlxSurfaceEmpty | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const { canvas } = project
  const state = !preview && showAllLayers ? undefined : pageScene(project, page.id, stateId)
  const camera = preview && cameraId === undefined ? initialCamera(project, page.id, state ?? null)
    : canvas.cameras.find(c => c.id === cameraId && c.pageId === page.id)
  const cameras = useMemo(() => canvas.cameras.filter(c => c.pageId === page.id), [canvas.cameras, page.id])
  const [tools, setTools] = useState<HTMLDivElement | null>(null)
  const [lens, setLens] = useState<{ key: number; id?: string; view: GlxViewport; base: Rect; rotation: number }>()
  const [expanded, setExpanded] = useState<{ id: string; previous?: string; prior?: GlxViewport }>()
  const framing = !preview && !readOnly ? lens : undefined
  const viewKey = preview ? JSON.stringify([page.id, 'run', camera?.id ?? ''])
    : camera ? JSON.stringify([page.id, camera.id]) : page.id
  const [view, setLocalView] = useState<GlxViewport & { key: string }>()
  const saved = view?.key === viewKey ? view : store.get(viewKey) ??
    (preview && !camera && cameraId === undefined ? store.get(page.id) : undefined) ?? { pan: origin }
  const { pan, zoom: manualZoom } = framing?.view ?? saved
  function setView(next: GlxViewport) {
    if (framing) {
      setLens({ ...framing, view: next })
      return
    }
    store.set(viewKey, next)
    setLocalView({ ...next, key: viewKey })
  }
  const [panMode, setHand] = useState(false)
  const [space, setSpace] = useState(false)
  const hand = panMode || space
  const [more, setMore] = useState(false)
  const [removal, setRemoval] = useState(false)
  const [hovered, setHovered] = useState<string>()
  const [guides, setGuides] = useState<Guide[]>([])
  const [overlap, setOverlap] = useState<{ x: number; y: number; blocks: Block[] }>()
  const [marquee, setMarquee] = useState<Rect>()
  const [draft, setDraft] = useState<Map<string, Block>>()
  const [pending, setPending] = useState(false)
  const pageRect = { ...origin, w: page.width, h: page.height }
  const blocks = useMemo(() => blocksForPage(project, page.id), [project, page.id])
  // Keep the DOM order stable when only the layer order changes. Re-appending an iframe reloads it.
  const order = new Map(blocks.map((b, index) => [b.id, index + 1]))
  const imageHit = useImageHit(blocks, project.files, preview, viewport)
  const background = backgroundForPage(project, page)
  const url = useProjectBackground(backgroundUrl ? undefined : background.image, project.files)
  const image = backgroundUrl ?? url
  const visible = useMemo(() => blocks.filter(b => preview
    ? !hiddenBlockIds?.includes(b.id) && (shownBlockIds?.includes(b.id) || blockVisibleForReader(b, state))
    : !b.hidden && inScene(state, b)),
  [blocks, state, preview, hiddenBlockIds, shownBlockIds])
  const editable = visible.filter(b => !b.locked)
  const cameraTarget = camera?.blockId && visible.find(b => b.id === camera.blockId)
  const focus = camera?.viewport ?? (cameraTarget ? visualFrame(cameraTarget) : undefined)
  const target = framing?.base ?? focus ?? pageRect
  const margin = focus ? 0 : 24
  const fit = Math.min(Math.max(1, size.w - margin * 2) / target.w, Math.max(1, size.h - margin * 2) / target.h)
  const projection = glxViewProjection(target, size, framing?.rotation ?? (focus && camera?.rotation), manualZoom ?? fit, pan)
  const { left, top, zoom, rotation } = projection
  const chosen = editable.filter(b => selected.includes(b.id))
  const behaviorTarget = chosen.length === 1 && selected.length === 1 && canClickPlacement(chosen[0].path) ? chosen[0] : undefined
  const groups = [...new Set(chosen.flatMap(b => b.groupId ? [b.groupId] : []))]
  const inOneGroup = groups.length === 1 && chosen.every(b => b.groupId)
  const siblings = inOneGroup ? editable.filter(b => b.groupId === groups[0]) : []
  const insideGroup = siblings.length > chosen.length
  const chosenFrames = chosen.map(b => draft?.get(b.id) ?? b)
  const selection = chosenFrames.length ? bounds(chosenFrames) : undefined
  const outline = chosenFrames.length ? visualBounds(chosenFrames) : undefined
  const selectionAngle = rotation + (chosenFrames.length === 1 ? chosenFrames[0].rotation ?? 0 : 0)
  const projected = selection && screenRect(projection, selection)
  const selectionKey = JSON.stringify(selected)
  useLayoutEffect(() => { setMore(false); setRemoval(false); setOverlap(undefined) }, [selectionKey, preview, project])
  // Pointer motion only changes geometry. Don't recreate iframes or media as we drag.
  const views = useMemo(() => ({
    page: renderFile(page.path, undefined, true),
    blocks: new Map(blocks.map(b => [b.id, renderFile(b.path, b.id, visible.includes(b))])),
  }), [page.path, blocks, renderFile, visible])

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

  // User zoom and pan stay immediate. Only an authored change of page or shot can animate.
  useLayoutEffect(() => {
    if (!size.w || !size.h) return
    const el = world.current!
    const last = previous.current
    const transform = el.style.transform
    previous.current = { transform, preview, camera: camera?.id }
    if (last?.preview === preview && last.camera === camera?.id && last.transform === transform) return
    const from = transition.current?.playState === 'running' ? getComputedStyle(el).transform : last?.transform
    transition.current?.cancel()
    transition.current = preview && (!last?.preview || last.camera !== camera?.id) ? glxViewTransition(el, {
      from, camera, transition: page.transition, pageChanged: !last?.preview,
    }) : undefined
  })
  useLayoutEffect(() => () => transition.current?.cancel(), [])

  function reset() {
    setView({ pan: origin })
  }
  function beginFraming(id?: string) {
    if (preview || readOnly) return
    cancel()
    setHand(false)
    setHovered(undefined)
    setOverlap(undefined)
    onOriginalLeave?.()
    const item = cameras.find(c => c.id === id)
    const requested = lensRect(item, blocks)
    setLens(old => ({ key: (old?.key ?? 0) + 1, id: id ?? camera?.id, base: target, rotation: requested ? 0 : -rotation,
      view: requested ? fitLens(target, requested, size, 0, item?.rotation) : saved }))
    viewport.current?.focus({ preventScroll: true })
  }
  function finishFraming() {
    setLens(undefined)
    setGuides([])
    setHand(false)
    viewport.current?.focus({ preventScroll: true })
  }
  function enterCamera(id: string) {
    if (!onCamera) return
    const key = JSON.stringify([page.id, id])
    setExpanded({ id, previous: cameraId, prior: store.get(key) })
    store.delete(key)
    setLocalView(undefined)
    finishFraming()
    onCamera(id)
  }
  function returnToView() {
    if (!expanded || !onCamera) return
    const key = JSON.stringify([page.id, expanded.id])
    if (expanded.prior) store.set(key, expanded.prior)
    else store.delete(key)
    setLocalView(undefined)
    setExpanded(undefined)
    onCamera(expanded.previous)
  }
  function cancel() {
    waiting.current = null
    const id = gesture.current?.id
    gesture.current = null
    if (id !== undefined && viewport.current?.hasPointerCapture(id)) viewport.current.releasePointerCapture(id)
    setDraft(undefined)
    setMarquee(undefined)
    setGuides([])
  }
  useLayoutEffect(() => {
    if (gesture.current?.kind === 'transform') cancel()
  }, [project])
  useLayoutEffect(() => {
    cancel()
    setLens(undefined)
    setHand(false)
    setSpace(false)
  }, [cameraId, stateId, showAllLayers, preview, readOnly])
  const measured = size.w > 0 && size.h > 0
  useLayoutEffect(() => {
    if (frameCamera && measured) beginFraming(frameCamera.id)
  }, [frameCamera, measured])

  useLayoutEffect(() => {
    if (preview) return
    const node = viewport.current!
    const down = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.code !== 'Space' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
        !node.matches(':hover') || (event.target instanceof Element && event.target.closest('input,textarea,select,button,[contenteditable=true]'))) return
      event.preventDefault()
      setSpace(true)
    }
    const release = () => setSpace(false)
    const up = (event: globalThis.KeyboardEvent) => { if (event.code === 'Space') release() }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', release)
    }
  }, [preview])

  function scaleBy(factor: number, pointer: Point = origin) {
    const current = framing?.view ?? store.get(viewKey) ?? saved
    const before = current.zoom ?? fit
    const next = Math.max(Math.min(.05, fit), Math.min(Math.max(8, fit), before * factor))
    const ratio = next / before
    setView({ zoom: next, pan: {
      x: current.pan.x * ratio + (1 - ratio) * pointer.x,
      y: current.pan.y * ratio + (1 - ratio) * pointer.y,
    } })
  }

  async function commit(operations: Operations, edit = onEdit) {
    if (preview || readOnly || pending || !operations.length) { setDraft(undefined); return false }
    setPending(true)
    try { await edit(operations); return true }
    catch (error) { onError(error instanceof Error ? error.message : '画布更改未能提交'); return false }
    finally { setPending(false); setDraft(undefined) }
  }

  function point(event: ScreenPoint) {
    const rect = viewport.current!.getBoundingClientRect()
    return fromScreen(projection, { x: event.clientX - rect.left, y: event.clientY - rect.top })
  }

  function candidates(p: Point) {
    return [...visible].reverse().filter(b => {
      const { x, y } = localPoint(b, p)
      return x >= 0 && x <= 1 && y >= 0 && y <= 1 && imageHit(b, x, y)
    })
  }

  function locate(p: Point) {
    const block = candidates(p)[0]
    if (block?.locked || (!block && !contains(pageRect, { ...p, w: 0, h: 0 }))) return
    const rect = block?.frame ?? pageRect
    const scale = block && blockScale(block)
    const { x, y } = block ? localPoint(block, p) : { x: p.x / rect.w, y: p.y / rect.h }
    const info: OpenPoint = { x, y, width: scale?.width ?? rect.w, height: scale?.height ?? rect.h,
      ...(block && { blockId: block.id }) }
    const path = block?.path ?? page.path
    const edge = block && Math.min(Math.min(x, 1 - x) * rect.w, Math.min(y, 1 - y) * rect.h)
      < Math.min(5 / zoom, rect.w / 5, rect.h / 5)
    return { path, info, inside: html(path) && !edge }
  }

  function hover(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current) { track(event, false); return }
    if (preview || pending || readOnly || hand || framing || event.buttons) return
    if ((event.target as Element).closest('.glx-surface-selection')) { onOriginalLeave?.(); return }
    const hit = locate(point(event))
    setHovered(hit?.info.blockId)
    if (hit?.inside && !unavailable(hit.info)) onOriginalHover?.(event, hit.path, hit.info)
    else onOriginalLeave?.()
  }

  function chooseAt(event: MouseEvent<HTMLDivElement>) {
    if (preview || readOnly || hand || framing || pending || isControl(event)) return
    const location = point(event)
    const hits = candidates(location)
    if (!hits.length && onContextInsert && !(event.target as Element).closest('.glx-surface-selection')) {
      event.preventDefault()
      onContextInsert({ ...location, clientX: event.clientX, clientY: event.clientY })
      return
    }
    const blocks = hits.filter(b => !b.locked)
    if (blocks.length < 2) return
    event.preventDefault()
    const rect = event.currentTarget.getBoundingClientRect()
    setOverlap({ x: event.clientX - rect.left, y: event.clientY - rect.top, blocks })
  }

  useLayoutEffect(() => {
    const node = viewport.current!
    function wheel(event: WheelEvent) {
      if (gesture.current || event.defaultPrevented) return
      if (preview && (!event.deltaY || (event.target as Element).closest('.glx-surface-original, .glx-surface-block'))) return
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.h : 1
      if (preview || event.ctrlKey || event.metaKey) {
        const rect = node.getBoundingClientRect()
        scaleBy(Math.exp(-event.deltaY * unit * .002), {
          x: event.clientX - rect.left - size.w / 2,
          y: event.clientY - rect.top - size.h / 2,
        })
      } else {
        const hit = locate(point(event))
        const fallback = () => {
          if (!node.isConnected || node.closest('[hidden], [data-preview=true]') || gesture.current) return
          const dx = event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX
          const dy = event.shiftKey && !event.deltaX ? 0 : event.deltaY
          const current = framing?.view ?? store.get(viewKey) ?? { pan: origin }
          setView({ zoom: current.zoom, pan: { x: current.pan.x - dx * unit, y: current.pan.y - dy * unit } })
        }
        if (hand || framing || !hit?.inside || !onOriginalWheel?.(event, hit.path, hit.info, fallback)) fallback()
      }
      event.preventDefault()
      event.stopPropagation()
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  })

  // Only the active page frame can hand unused space back to the trial.
  // Nested placements, documents and simulation controls keep their own input.
  useLayoutEffect(() => {
    if (!preview) return
    const node = viewport.current!
    function receive(event: MessageEvent) {
      const m = event.data
      if (gesture.current || (m?.type !== 'glx.trial.pan' && m?.type !== 'glx.trial.zoom')) return
      const frame = node.querySelector<HTMLIFrameElement>('.glx-surface-page > .glx-surface-original iframe')
      if (!frame || frame.contentWindow !== event.source || frame.closest('[hidden],[inert]')) return
      if (m.type === 'glx.trial.pan') {
        if (!Number.isFinite(m.dx) || !Number.isFinite(m.dy)) return
        const current = store.get(viewKey) ?? saved
        setView({ zoom: current.zoom, pan: { x: current.pan.x + m.dx, y: current.pan.y + m.dy } })
      } else if ([m.x, m.y, m.delta].every(Number.isFinite) && m.x >= 0 && m.x <= 1 && m.y >= 0 && m.y <= 1) {
        const at = toScreen(projection, { x: page.width * m.x, y: page.height * m.y })
        scaleBy(Math.exp(-m.delta * .002), { x: at.x - size.w / 2, y: at.y - size.h / 2 })
      }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  })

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
    if (preview || readOnly || hand || framing || pending || isControl(event) ||
      event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return
    if ((event.target as Element).closest('.glx-surface-selection')) return
    const hit = locate(point(event))
    if (!hit || unavailable(hit.info)) return
    if (hit.inside && onOriginalDoubleClick?.(event, hit.path, hit.info)) return
    onOpen(hit.path, hit.info)
  }

  function down(event: PointerEvent<HTMLDivElement>) {
    if (pending || gesture.current || isControl(event) || (event.button !== 0 && event.button !== 1)) return
    if (preview) {
      if (!(event.target as Element).closest('.glx-surface-original, .glx-surface-block')) beginPan(event)
      return
    }
    waiting.current = null
    setOverlap(undefined)
    onOriginalLeave?.()
    const view = event.currentTarget
    const start = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, moved: false }
    const element = event.target as HTMLElement
    const edge = element.closest<HTMLElement>('[data-rotate]') ? 'rotate' : element.dataset.resize
    const moveSelection = element.hasAttribute('data-move-selection')
    const additive = event.shiftKey || event.ctrlKey || event.metaKey
    const panning = hand || framing || event.button === 1
    const anchor = point(event)
    const block = !edge && !moveSelection && !panning ? candidates(anchor)[0] : undefined
    const blockId = block?.id
    if (block?.locked) return
    const boxStart = () => {
      gesture.current = { ...start, kind: 'box', anchor: toScreen(projection, anchor), keep: additive ? selected : [] }
    }
    // Shift selects placements. Ctrl/Meta can extend an inner selection in the
    // page or in the HTML placement whose content is already selected.
    const innerAdd = additive && !event.shiftKey && (!blockId || !!view.querySelector(
      '[data-block-id="' + CSS.escape(blockId) + '"] .glx-inline-outline[data-selected=true]'))
    if (!panning && (!additive || innerAdd) && !event.altKey && !edge && !moveSelection && !readOnly && onOriginalPointer) {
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
    const toggle = block && additive && chosen.includes(block) ? block.id : undefined
    if (block && !toggle && (!chosen.includes(block) || (block.groupId && chosen.length > 1))) {
      items = additive ? [...chosen, block] : [block]
      onSelect(ids(items), !additive ? locate(anchor)?.info : undefined)
    } else if (!additive && !edge && items.length === 1 && /\.pptx$/i.test(items[0].path)) {
      const point = locate(anchor)?.info
      if (point?.blockId === items[0].id) onSelect(ids(items), point)
    }
    if (!readOnly && items.length) gesture.current = { ...start, kind: 'transform', items, edge, toggle, edit: onEdit }
  }

  function beginPan(event: PointerEvent<HTMLElement>) {
    if (gesture.current || event.button > 1) return
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = { id: event.pointerId, kind: 'pan', pan, moved: false,
      start: { x: event.clientX, y: event.clientY } }
  }

  function track(event: ScreenPoint & { pointerId: number; altKey?: boolean; shiftKey?: boolean }, finish: boolean) {
    const action = gesture.current
    if (!action || event.pointerId !== action.id) return
    const dx = event.clientX - action.start.x, dy = event.clientY - action.start.y
    if (finish) gesture.current = null
    if (!action.moved && Math.hypot(dx, dy) < 3) {
      // Shift-click toggles membership. Shift-drag on the same object constrains the axis.
      if (finish && action.kind === 'transform' && action.toggle) onSelect(ids(action.items).filter(id => id !== action.toggle))
      return
    }
    action.moved = true
    if (action.kind === 'pan') {
      setView({ zoom: manualZoom, pan: { x: action.pan.x + dx, y: action.pan.y + dy } })
    } else if (action.kind === 'box') {
      const { x, y } = action.anchor
      const rect = { x: x + Math.min(dx, 0), y: y + Math.min(dy, 0), w: Math.abs(dx), h: Math.abs(dy) }
      setMarquee(finish ? undefined : rect)
      if (finish) onSelect([...new Set([...action.keep, ...ids(enclosed(visible.map(b => projectedBlock(projection, b)), rect))])])
    } else {
      const { items, edge } = action
      let next: Block[]
      if (edge === 'rotate') {
        const rect = bounds(items)
        const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2
        const start = point({ clientX: action.start.x, clientY: action.start.y })
        const end = point(event)
        const angle = Math.atan2(end.y - cy, end.x - cx) - Math.atan2(start.y - cy, start.x - cx)
        const degrees = ((angle * 180 / Math.PI + 540) % 360) - 180
        next = rotate(items, event.shiftKey ? Math.round(degrees / 15) * 15 : degrees)
      } else {
        const moving = action.moving ??= new Set(ids([...items, ...followAnchors(blocks, items)]))
        const targets = [pageRect, ...visible.filter(b => !moving.has(b.id)).map(visualFrame)]
        const offset = turn({ x: dx / zoom, y: dy / zoom }, -rotation)
        const result = dragBlocks(items, offset, edge, targets, event.altKey ? 0 : 4 / zoom, !!event.shiftKey)
        next = result.blocks
        setGuides(finish ? [] : result.guides)
      }
      setDraft(new Map([...next, ...followAnchors(blocks, next)].map(b => [b.id, b])))
      // Keep the edit bound to the revision at pointer-down.
      if (finish) void commit(changes(items, next), action.edit)
    }
  }

  const canGroup = chosen.length > 1 && !inOneGroup
  async function duplicate() {
    if (!chosen.length) return
    const offset = turn({ x: 24, y: 24 }, -rotation)
    const operations = duplicatePlacements(chosen, offset.x, offset.y)
    if (await commit(operations)) onSelect(operations[0].copies.map(copy => copy.newBlockId))
  }
  function group() {
    if (canGroup) void commit([{ op: 'block.group', groupId: crypto.randomUUID(), blockIds: ids(chosen) }])
  }
  function ungroup() { void commit(groups.map(groupId => ({ op: 'block.ungroup', groupId, pageId: page.id }))) }
  const deleting = new Set(ids(chosen))
  const affected = canvas.cameras.filter(c => c.blockId && deleting.has(c.blockId))
  const losesCamera = (id?: string) => !!id && affected.some(c => c.id === id)
  const related = affected.length > 0 && [...project.deck.pages, ...canvas.blocks].some(owner =>
    owner.outlets?.some(link => losesCamera(link.cameraId)) || ('onClick' in owner && losesCamera(owner.onClick?.cameraId)))
  const drops = canvas.blocks.filter(b => !deleting.has(b.id) && b.onClick?.dropBlockId && deleting.has(b.onClick.dropBlockId))
  function remove(fields?: FormData) {
    if (!fields && (affected.length || drops.length)) { setRemoval(true); return }
    const operations: Operations = []
    drops.forEach((source, i) => {
      const dropBlockId = fields?.get(String(i))
      // Removing an unreplaced drop target already removes its entire action.
      if (!source.onClick || typeof dropBlockId !== 'string' || !dropBlockId) return
      const onClick = { ...source.onClick, dropBlockId }
      if (losesCamera(onClick.cameraId)) delete onClick.cameraId
      operations.push({ op: 'block.update', blockId: source.id, patch: { onClick } })
    })
    for (const item of chosen) operations.push({ op: 'block.remove', blockId: item.id })
    void commit(operations)
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (preview || event.target !== event.currentTarget || event.altKey || event.nativeEvent.isComposing) return
    const key = event.key.toLowerCase()
    const modified = event.ctrlKey || event.metaKey
    const step = event.shiftKey ? 10 : 1
    if (key === 'escape') {
      if (overlap) setOverlap(undefined)
      else if (removal) setRemoval(false)
      else if (more) setMore(false)
      else if (gesture.current) cancel()
      else if (framing) finishFraming()
      else if (hand) setHand(false)
      else if (insideGroup) onSelect(ids(siblings))
      else onSelect([])
    } else if (event.code === 'Space' && !modified) {
      setSpace(true)
      onOriginalLeave?.()
    } else if (pending || gesture.current || framing || removal) return
    else if (modified && key === 'a') onSelect(ids(editable))
    else if (readOnly) return
    else if (modified && key === 'd' && chosen.length) void duplicate()
    else if (modified && key === 'g') event.shiftKey ? ungroup() : group()
    else if (modified || !selection) return
    else if (key === 'delete' || key === 'backspace') remove()
    else if (key === 'enter' && chosen.length === 1) onOpen(chosen[0].path)
    else if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key)) {
      void commit(changes(chosen, translate(chosen, turn({
        x: key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0,
        y: key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0,
      }, -rotation))))
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  function button(label: string, icon: ReactNode, run: () => void, disabled = false, pressed?: boolean, focusCanvas = true) {
    return <button type="button" key={label} title={label} aria-label={label} aria-pressed={pressed}
      disabled={disabled || pending} onClick={() => { run(); if (focusCanvas) viewport.current?.focus({ preventScroll: true }) }}>{icon}</button>
  }
  const layer = (direction: Parameters<typeof moveLayers>[2]) => () => void commit(moveLayers(canvas.blocks, chosen, direction, blocks))
  const batch = (patch: { hidden?: boolean; locked?: boolean }) => () => void commit(chosen.map(b =>
    ({ op: 'block.update', blockId: b.id, patch })))
  const arrange = alignments.map(([label, Icon, axis, amount]) =>
    button(label, <Icon />, () => void commit(alignBlocks(chosen, pageRect, axis, amount))))
  const stack = <>
    {button('置于顶层', <BringToFront />, layer('front'))}
    {button('置于底层', <SendToBack />, layer('back'))}
  </>
  const visibleOutline = outline && visualBounds(chosenFrames.map(b => projectedBlock(projection, b)))
  const toolbar = visibleOutline && {
    left: visibleOutline.x + visibleOutline.w / 2,
    top: visibleOutline.y,
    bottom: visibleOutline.y + visibleOutline.h,
  }
  const floating = toolbar && {
    left: Math.max(Math.min(205, size.w / 2), Math.min(Math.max(size.w / 2, size.w - 205), toolbar.left)),
    top: toolbar.bottom + 55 <= size.h ? Math.max(6, toolbar.bottom + 14) : Math.max(6, Math.min(size.h - 46, toolbar.top - 70)),
  }
  // Live HTML manages focus on its iframe, leaving an adjacent refresh control accessible.
  const innerEdit = (path: string) => !!onOriginalPointer && html(path) && typeof project.files[path] === 'string'
  return <div className="glx-surface" data-preview={preview} data-hand={hand} data-readonly={readOnly} data-framing={!!framing}>
    <div className="glx-surface-viewport" ref={viewport} tabIndex={preview ? -1 : 0} role="region" aria-label="自由画布"
      onPointerDown={down} onPointerMove={hover} onPointerLeave={() => { setHovered(undefined); onOriginalLeave?.() }}
      onPointerUp={event => track(event, true)} onContextMenu={chooseAt}
      onPointerCancel={cancel} onLostPointerCapture={event => { if (gesture.current?.id === event.pointerId) cancel() }}
      onDoubleClick={openAt} onKeyDown={keyboard}>
      <div className="glx-surface-world" ref={world} data-camera-id={camera?.id} data-zoom={zoom}
        data-rotation={rotation} style={{ transform: projection.transform }}>
        <div className="glx-surface-page" data-page-id={page.id} data-source-path={page.path}
          style={{ width: page.width, height: page.height, overflow: preview && !focus ? 'hidden' : 'visible',
            backgroundColor: background.color, backgroundImage: image ? 'url(' + JSON.stringify(image) + ')' : undefined }}>
          <div className="glx-surface-original" inert={!preview && !innerEdit(page.path)}>{views.page}</div>
          {canvas.blocks.filter(b => order.has(b.id)).map(original => {
            const b = draft?.get(original.id) ?? original
            const scale = blockScale(b)
            const transparentTarget = !preview && !!b.onClick && (b.opacity === 0 || b.image?.opacity === 0)
            return <div key={b.id} className="glx-surface-block" data-block-id={b.id} data-selected={!framing && chosen.includes(original)}
              data-inner-edit={innerEdit(b.path)} data-hover={b.id === hovered} data-locked={b.locked} data-rotation={b.rotation}
              data-source-path={b.path} data-transparent-target={transparentTarget || undefined}
              style={{ ...box(b.frame), zIndex: order.get(b.id), opacity: transparentTarget ? undefined : b.opacity,
                transform: b.rotation ? 'rotate(' + b.rotation + 'deg)' : undefined }} hidden={!visible.includes(original)}>
              <div className="glx-surface-original" inert={!preview && !innerEdit(b.path)} style={scale}
                data-scale-x={scale && b.frame.w / scale.width} data-scale-y={scale && b.frame.h / scale.height}>
                {views.blocks.get(b.id)}
              </div>
            </div>
          })}
        </div>
      </div>
      {guides.length > 0 && <div className="glx-surface-guides" style={{ left, top, transform: 'rotate(' + rotation + 'deg)' }}>
        {guides.map(({ axis, at, from, to }) => <div className="glx-surface-guide" key={axis} style={axis === 'x'
          ? { left: at * zoom, top: from * zoom, width: 1, height: (to - from) * zoom }
          : { top: at * zoom, left: from * zoom, height: 1, width: (to - from) * zoom }} />)}
      </div>}
      {framing && <GlxCameraFrames key={framing.key} tools={tools} page={{ id: page.id, w: page.width, h: page.height }}
        cameras={cameras} initialId={framing.id} hand={hand} pending={pending} onEdit={onEdit} save={commit}
        selected={outline} blocks={blocks} visible={visible} screen={{ ...size, ...projection }}
        route={cameraRoute(project, routeId)} onEnter={onCamera && enterCamera} onGuides={setGuides}
        fit={(rect, angle) => setView(fitLens(target, rect, size, rotation, angle))} exit={finishFraming} />}
      {!preview && !framing && projected && <div className="glx-surface-selection" style={{ ...box(projected),
        transform: selectionAngle ? 'rotate(' + selectionAngle + 'deg)' : undefined }}>
        {!hand && !readOnly && <span data-rotate title="旋转 · 按住 Shift 每次 15°"
          style={projected.y < 38 && !selectionAngle ? { top: 24, left: 24 } : undefined}><RotateCw /></span>}
        {!hand && !readOnly && ['n', 's', 'w', 'e'].map(edge =>
          <span key={'move-' + edge} data-move-selection={edge} title={chosen.length > 1 ? '拖动选框一起移动' : '拖动外框移动整件'} />)}
        {!hand && !readOnly && handles.map(edge => <span key={edge} data-resize={edge} style={{
          left: edge.includes('w') ? 0 : edge.includes('e') ? '100%' : '50%',
          top: edge.includes('n') ? 0 : edge.includes('s') ? '100%' : '50%', cursor: edge + '-resize',
        }} />)}
      </div>}
      {marquee && <div className="glx-surface-marquee" style={box(marquee)} />}
    </div>
    <div role="group" aria-label="画布工具" className="glx-surface-controls">
      {!preview && !readOnly && !framing && floating && !draft && !marquee && !hand && !overlap &&
        <div className="glx-surface-floating" style={removal ? { left: floating.left } : floating} data-removing={removal || undefined}>
          {removal ? <form className="glx-surface-removal" onSubmit={event => {
            event.preventDefault()
            remove(new FormData(event.currentTarget))
            viewport.current?.focus({ preventScroll: true })
          }} onKeyDown={event => {
            if (event.key !== 'Escape') return
            event.stopPropagation()
            setRemoval(false)
            viewport.current?.focus({ preventScroll: true })
          }}>
            {!!affected.length && <span role="alert">将同时删除 {affected.length} 个跟随镜头{related && '及其关联跳转'}</span>}
            {!!drops.length && <strong>移除落点会影响 {drops.length} 个拖入动作</strong>}
            {drops.map((source, i) => {
              const options = canvas.blocks.filter(b => !deleting.has(b.id) && canDropPlacement(project, source, b))
              const target = chosen.find(b => b.id === source.onClick?.dropBlockId)!
              return <label key={source.id}>
                <span>{blockName(source)} → {blockName(target)}</span>
                <select name={String(i)} aria-label={'为' + blockName(source) + '改接落点'} disabled={pending}>
                  <option value="">解除拖入动作</option>
                  {options.map(b => <option key={b.id} value={b.id}>改到 {blockName(b)}</option>)}
                </select>
                {losesCamera(source.onClick?.cameraId) && <small>原镜头将被删除。改接后进入原目标页。</small>}
              </label>
            })}
            <footer>
              {button('取消移除', '取消', () => setRemoval(false))}
              <button type="submit" aria-label="确认移出画布" disabled={pending}>确认移除</button>
            </footer>
          </form> : more ? <>
            {button('返回选区工具', <ChevronLeft />, () => setMore(false))}
            {chosen.length === 1 ? arrange : stack}
            {button('上移一层', <ArrowUp />, layer('up'))}
            {button('下移一层', <ArrowDown />, layer('down'))}
            {button('复制选区', <Copy />, () => void duplicate())}
            {button('锁定选中对象', <Lock />, batch({ locked: true }))}
            {button('编辑时隐藏', <EyeOff />, batch({ hidden: true }))}
            {button('移出画布', <Trash2 />, remove)}
          </> : <>
            <span>{chosen.length} 项{selected.length > chosen.length && ' · 跳过 ' + (selected.length - chosen.length)}</span>
            {insideGroup && button('选择整组 (Esc)', '选择整组 · Esc', () => onSelect(ids(siblings)))}
            {chosen.length === 1 && button('编辑原件', <SquarePen />, () => onOpen(chosen[0].path))}
            {onBehavior && behaviorTarget && <>
              {button('互动', <><MousePointerClick />互动</>, () => onBehavior(behaviorTarget.id, 'action'), false, undefined, false)}
              {button('动画', <><Play />动画</>, () => onBehavior(behaviorTarget.id, 'animation'), false, undefined, false)}
            </>}
            {onAsk && button('让 AI 修改选区', <><Sparkles /> AI</>, () => onAsk(ids(chosen)), false, undefined, false)}
            {canGroup && button('组合', <Group />, group)}
            {groups.length > 0 && button('取消组合', <Ungroup />, ungroup)}
            <i />
            {chosen.length > 1 ? arrange : stack}
            {units(chosen).length > 2 && <>
              {button('水平等距', <AlignHorizontalSpaceBetween />, () => void commit(distributeBlocks(chosen, 'x')))}
              {button('垂直等距', <AlignVerticalSpaceBetween />, () => void commit(distributeBlocks(chosen, 'y')))}
            </>}
            {button('更多选区操作', <Ellipsis />, () => setMore(true))}
          </>}
        </div>}
      {overlap && <div className="glx-surface-overlap" style={{ left: Math.min(overlap.x, size.w - 198),
        top: Math.min(overlap.y, size.h - 168) }}>
        <strong>选择重叠对象</strong>
        {overlap.blocks.map(b => <button key={b.id} type="button" onClick={() => {
          setOverlap(undefined)
          onSelect([b.id])
          viewport.current?.focus({ preventScroll: true })
        }}>{b.name || b.path}</button>)}
      </div>}
      <div className="glx-surface-tools">
        {preview && <>
          <button type="button" className="glx-trial-pan" aria-label="平移画布" title="拖动这里或按方向键平移画面"
            onPointerDown={beginPan} onPointerMove={event => track(event, false)} onPointerUp={event => track(event, true)}
            onPointerCancel={cancel} onLostPointerCapture={event => { if (gesture.current?.id === event.pointerId) cancel() }}
            onKeyDown={event => {
              const dx = event.key === 'ArrowRight' ? 40 : event.key === 'ArrowLeft' ? -40 : 0
              const dy = event.key === 'ArrowDown' ? 40 : event.key === 'ArrowUp' ? -40 : 0
              if (!dx && !dy) return
              event.preventDefault()
              setView({ zoom: manualZoom, pan: { x: pan.x + dx, y: pan.y + dy } })
            }}><Hand />拖动平移</button>
          {!!cameras.length && onCamera && <select aria-label="切换讲解镜头" value={camera?.id ?? ''}
            onChange={event => onCamera(event.target.value)}>
            <option value="">全景</option>
            {cameras.map(item => <option key={item.id} value={item.id}
              disabled={!!item.blockId && !visible.some(b => b.id === item.blockId)}>{item.name}</option>)}
          </select>}
        </>}
        {!preview && <>
          {!framing && button('选择', <MousePointer2 />, () => setHand(false), false, !hand)}
          {button('平移画布', <Hand />, () => setHand(!hand), false, hand)}
          {!readOnly && !framing && button('取景', <><Focus />取景</>, () => beginFraming())}
          {!framing && expanded && expanded.id === camera?.id && button('返回原视野', <><ChevronLeft />原视野</>, returnToView)}
          <i />
          {framing ? <div className="glx-camera-tools" ref={setTools} /> :
            readOnly ? <span role="status">生成中 · 只读预览</span> : selection ?
            <span>{chosen.length} 项 · Shift 限轴或等比 · Alt 暂停吸附</span> :
            <span>{onOriginalPointer ? '双击改字 · 拖边缘移动整件 · 空白处框选' : '拖动框选 · 双击编辑原件'}</span>}
        </>}
        {!framing && <span className="glx-surface-size">{Math.round(selection && !preview ? selection.w : target.w)} × {Math.round(selection && !preview ? selection.h : target.h)}</span>}
        <i />
        {button('缩小', <Minus />, () => scaleBy(.8))}
        {button('实际大小', Math.round(zoom * 100) + '%', () => setView({ zoom: 1, pan: origin }))}
        {button('放大', <Plus />, () => scaleBy(1.25))}
        {button('适应窗口', <Scan />, reset)}
      </div>
    </div>
  </div>
}
