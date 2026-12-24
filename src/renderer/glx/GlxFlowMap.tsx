import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type Ref } from 'react'
import {
  ArrowDownLeft, ArrowUpRight, Camera, ChevronLeft, ChevronRight, Crosshair, FileCode2, Flag,
  LayoutGrid, ListFilter, ListTree, Minus, MousePointer2, Play, Plus, Route, Scan, Search, X, Zap,
} from 'lucide-react'
import { entryPage, pageRequirements, type ProjectData } from '../../core/v2/guolingProject'
import { flowGraph, flowWrite, type FlowEdge, type FlowEdit } from './glxFlowSource'
import { resolveTrailStep, type GlxTrailStep } from './glxPathCheck'
import { useGlxFlowFocus } from './useGlxFlowFocus'
import { card, centerFlow, fitFlow, flowCurve, flowPositions, initialSpace, zoomFlow, type FlowPoint, type FlowPose } from './glxFlowLayout'
import { GlxFlowConnection, type FlowDraft } from './GlxFlowConnection'
import { GlxFlowOutline } from './GlxFlowOutline'
import { GlxFlowRoutes } from './GlxFlowRoutes'
import type { GlxRouteProps } from './GlxRouteManager'
import type { GlxInspectorHandle } from './useGlxInspectorDrafts'
import { GlxPageThumbnail } from './GlxPageThumbnail'
import type { Operations, RailEdit } from './glxPageOperations'
import './GlxPageRail.css'
import './glxFlowMap.css'

export type FlowTrailStep = GlxTrailStep
const gesture = (e: FlowEdge) => [e.triggerLabel, e.source, e.effect].filter(Boolean).join(' · ')
type Props = GlxRouteProps & {
  project: ProjectData
  pageId: string
  selectedPages?: string[]
  onSelectPages?(ids: string[]): void
  onPage(id: string): void
  onEdit: RailEdit
  onError(message: string): void
  onOpenPage(pageId: string, blockId?: string): void
  onOpenSource?(path: string, pageId?: string, blockId?: string): void
  onOpenTrigger?(edge: FlowEdge): void
  onPlay?(pageId: string): void
  onClose(): void
  readOnly?: boolean
  edgeId?: string
  onEdge?(id?: string): void
  trail?: readonly FlowTrailStep[]
  initialRouteView?: boolean
  editorRef?: Ref<GlxInspectorHandle>
  onDirtyChange?(dirty: boolean): void
}

type Dragging = {
  pointer: number; start: FlowPoint; pose: FlowPose
  kind: 'pan' | 'move' | 'add' | 'from' | 'to'
  id: string; point?: FlowPoint; edge?: FlowEdge; moved?: boolean
}
const pointOf = (e: PointerEvent): FlowPoint => ({ x: e.clientX, y: e.clientY })
type View = '全部' | '来路' | '去向' | '断线' | '路线' | '本次经过'
type RouteLine = { from: string; to: string; label: string; edge?: FlowEdge; step?: number }

export function GlxFlowMap(props: Props) {
  const { project, pageId, onPage, onEdit, onError, onClose, onPlay, onOpenPage, onOpenSource, readOnly,
    onSelectPages, onEdge, selectedPages = [] } = props
  const pages = project.deck.pages
  const pageById = new Map(pages.map(p => [p.id, p]))
  const number = (id: string) => pages.findIndex(p => p.id === id) + 1
  const entry = entryPage(project)
  const { edges, sources } = useMemo(() => flowGraph(project), [project])
  const trail = useMemo(() => (props.trail ?? []).map(step => {
    const { matched } = resolveTrailStep(step, edges)
    return matched ? { ...step, edgeId: matched.id, label: gesture(matched) } : step
  }), [props.trail, edges])
  const [localEdge, setLocalEdge] = useState<string>()
  const selected = edges.find(edge => edge.id === (onEdge ? props.edgeId : localEdge))
  useGlxFlowFocus(selected, selectedPages)
  const active = selected?.from ?? pageId
  const page = pageById.get(active) ?? pages[0]
  const [view, setView] = useState<View>(props.initialRouteView ? '路线' : '全部')
  const routing = view === '路线'
  const routeEditor = useRef<GlxInspectorHandle>(null)
  const routeDirty = useRef(false)
  const flush = () => routeEditor.current?.flush() ?? Promise.resolve(true)
  useImperativeHandle(props.editorRef, () => ({ flush }))
  function afterRoute(callback: () => void) {
    if (routing && routeDirty.current) void flush().then(ok => { if (ok) callback() })
    else callback()
  }
  const [search, setSearch] = useState('')
  const [showDetails, setDetails] = useState(false)
  const [wide, setWide] = useState(false)
  const [outline, setOutline] = useState<boolean>()
  const showOutline = outline ?? wide
  const [pendingStart, setPending] = useState<string>()
  const [draft, setDraft] = useState<FlowDraft>()
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState(0)
  const [pose, setPose] = useState<FlowPose>()
  const [space, setSpace] = useState(initialSpace)
  const [prior, setPrior] = useState<FlowPose>()
  const [moving, setMoving] = useState<Map<string, FlowPoint>>()
  const [wire, setWire] = useState<{ from: FlowPoint; to: FlowPoint; over?: string }>()
  const viewport = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLElement>(null)
  const drag = useRef<Dragging | null>(null)
  const ignoreClick = useRef(false)
  const pending = useRef<{ initial: ProjectData; edit: FlowEdit; sourceId: string } | null>(null)
  const base = useMemo(() => flowPositions(pages), [pages])
  const positions = moving ?? base
  const fit = () => fitFlow([...base.values()], space)
  const auto = fit()
  const camera = pose ?? (auto.zoom < (pages.length > 4 ? .65 : .45) ? centerFlow(base.get(page.id)!, space, .85) : auto)
  const source = sources.filter(s => s.from === page.id)
  const incoming = edges.filter(e => e.to === page.id && e.from !== page.id)
  const broken = edges.filter(e => e.broken)
  const outgoing = edges.filter(e => e.from === page.id)
  const observing = view === '本次经过'
  const term = search.trim().toLocaleLowerCase()
  const matches = (s: string) => s.toLocaleLowerCase().includes(term)
  const results = pages.filter(p => matches([p.title, p.path, p.chapter, ...p.chapterPath ?? [],
    ...pageRequirements(p.requires).flatMap(group => [group.message,...group.variables?.map(v => v.name) ?? []])].join(' ')))
  const destination = (e: FlowEdge) => e.back ? '返回实际来处' : (e.to && pageById.get(e.to)?.title || '未连接')
    + (e.stateId ? ' · ' + (project.canvas.states.find(s => s.id === e.stateId)?.name ?? '状态已移除') : '')
    + (e.cameraId ? ' · ' + (project.canvas.cameras.find(c => c.id === e.cameraId)?.name ?? '镜头已移除') : '')
  const resultsEdges = edges.filter(e => matches([e.source, e.triggerLabel, destination(e), e.path, e.effect, e.issue, e.condition].join(' ')))
  const pagePoint = (id: string) => base.get(id) ?? { x: 0, y: 0 }
  const pickEdge = (id?: string) => { setLocalEdge(id); onEdge?.(id) }
  function resetSelection() {
    setDraft(undefined); setPending(undefined); pickEdge(); onSelectPages?.([])
  }
  function focus(ids: string[]) {
    const points = ids.filter(id => positions.has(id)).map(pagePoint)
    if (!points.length) return
    setPrior(camera)
    setPose(points.length === 1 ? centerFlow(points[0], space, Math.max(1, camera.zoom)) : fitFlow(points, space))
  }
  function selectPage(id: string, event?: MouseEvent) {
    if (pendingStart) { create(pendingStart, id); return }
    setDraft(undefined); pickEdge(); setSearch(''); setDetails(true)
    const additive = event?.metaKey || event?.ctrlKey
    const ids = additive ? selectedPages.includes(id) ? selectedPages.filter(p => p !== id) : [...selectedPages, id] : [id]
    onPage(ids.at(-1) ?? id); onSelectPages?.(ids)
  }
  function chooseEdge(edge: FlowEdge) {
    setSearch(''); setDraft(undefined); setPending(undefined)
    onPage(edge.from); onSelectPages?.([]); pickEdge(edge.id); setDetails(true)
    if (view !== '全部') setView('全部')
  }
  function inspectStep(i: number) {
    const item = trail[i]
    if (!item) return
    resetSelection(); setStep(i); setDetails(true); focus([item.from, item.to])
  }
  function create(from: string, to?: string, sourceId?: string) {
    if (readOnly || busy) return
    resetSelection(); onPage(from); onSelectPages?.([from])
    setView('全部'); setDraft({ from, to, sourceId }); setDetails(true)
  }
  function switchView(next: View) {
    setView(next); setPending(undefined); setDraft(undefined); setSearch('')
    if (next === '路线') {
      resetSelection(); setDetails(!project.canvas.routes?.length)
      if (!wide) setOutline(false)
    } else if (next === '本次经过') {
      resetSelection()
      if (trail.length) inspectStep(trail.length - 1)
      else setDetails(true)
    } else if (next === '全部') setPose(fit())
    else if (next === '断线') {
      resetSelection(); setDetails(true)
      focus(broken.map(e => e.from))
    }
    else {
      pickEdge()
      const neighbors = next === '来路' ? incoming.map(e => e.from) : outgoing.flatMap(e => e.to ?? [])
      focus([page.id, ...neighbors]); setDetails(true)
    }
  }
  async function perform(action: () => Promise<void>) {
    if (busy || readOnly) return
    setBusy(true)
    try { await action() }
    catch (error) { pending.current = null; onError(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  function write(edit: FlowEdit) {
    void perform(async () => {
      const result = flowWrite(project, edit)
      if (!result.operations.length && !result.changes?.length) return
      if (result.sourceId && !edit.remove) pending.current = { initial: project, edit, sourceId: result.sourceId }
      await onEdit(result.operations, result.changes)
      setDraft(undefined); setPending(undefined)
      if (edit.remove) { pickEdge(); onSelectPages?.([edit.from]) }
      else if (edit.from !== page.id) onPage(edit.from)
    })
  }
  useEffect(() => {
    const action = pending.current
    if (!action || action.initial === project) return
    pending.current = null
    const { edit, sourceId } = action
    const candidates = edges.filter(item => item.from === edit.from && item.sourceId === sourceId)
    const e = candidates.find(item => item.id === edit.edgeId) ?? candidates.find(item =>
      (!edit.to || item.to === edit.to) && (!edit.trigger || item.trigger === edit.trigger) &&
      (!edit.back || item.back) && (!edit.cameraId || item.cameraId === edit.cameraId)) ?? candidates[0]
    if (e) { pickEdge(e.id); onSelectPages?.([]); setDetails(true) }
  }, [edges, project])
  useLayoutEffect(() => {
    const element = viewport.current
    if (!element) return
    const measure = () => {
      const { clientWidth: w, clientHeight: h } = element
      if (w && h) setSpace({ w, h })
      setWide((root.current?.clientWidth ?? 0) >= 1090)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    if (root.current) observer.observe(root.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!selected) return
    setDetails(true)
    const sourcePoint = pagePoint(selected.from)
    const x = camera.x + camera.zoom * (sourcePoint.x + card.w / 2)
    const y = camera.y + camera.zoom * (sourcePoint.y + card.h / 2)
    if (x < 0 || x > space.w || y < 0 || y > space.h) focus([selected.from, selected.to ?? ''])
  }, [selected?.id])

  const groups = new Map<string, RouteLine[]>()
  const addRoute = (line: RouteLine) => {
    if (!positions.has(line.from) || !positions.has(line.to) || line.from === line.to) return
    const key = JSON.stringify([line.from, line.to].sort())
    const items = groups.get(key) ?? []; items.push(line); groups.set(key, items)
  }
  if (observing) trail.forEach((t, i) => addRoute({ ...t, label: (i + 1) + ' · ' + (t.label || '实际经过'), step: i }))
  else if (!routing) for (const e of view === '来路' ? incoming : view === '去向' ? outgoing : view === '断线' ? broken : edges) {
    if (e.to && !e.back) addRoute({ from: e.from, to: e.to, label: gesture(e), edge: e })
  }
  const occupied = { cards: [...positions.values()], ends: [], labels: [] }
  const distance = ([line]: RouteLine[]) => {
    const a = positions.get(line.from)!, b = positions.get(line.to)!
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
  const routes = [...groups.values()].sort((a, b) => distance(a) - distance(b)).map(lines => {
    const i = lines.findIndex(l => observing ? l.step === step : l.edge === selected)
    const line = lines[Math.max(0, i)]
    return { line, lines, i, geometry: flowCurve(positions.get(line.from)!, positions.get(line.to)!, occupied) }
  })
  const world = (e: PointerEvent) => {
    const bounds = viewport.current!.getBoundingClientRect()
    return { x: (e.clientX - bounds.left - camera.x) / camera.zoom, y: (e.clientY - bounds.top - camera.y) / camera.zoom }
  }
  function start(e: PointerEvent, kind: Dragging['kind'], id = '', point?: FlowPoint, edge?: FlowEdge) {
    if (e.button !== 0 || !e.isPrimary && e.pointerType === 'touch') return
    e.stopPropagation(); ignoreClick.current = false
    if (kind !== 'pan' && (readOnly || busy || observing)) return
    drag.current = { pointer: e.pointerId, start: pointOf(e), pose: camera, kind, id, point, edge }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  function shifted(e: PointerEvent, d: Dragging) {
    const dx = (e.clientX - d.start.x) / d.pose.zoom, dy = (e.clientY - d.start.y) / d.pose.zoom
    const next = new Map(base)
    for (const id of selectedPages.includes(d.id) ? selectedPages : [d.id]) {
      const p = base.get(id)
      if (p) next.set(id, { x: Math.round(p.x + dx), y: Math.round(p.y + dy) })
    }
    return next
  }
  function under(point: FlowPoint) {
    return [...base].find(([, p]) => point.x >= p.x && point.x <= p.x + card.w &&
      point.y >= p.y && point.y <= p.y + card.h)?.[0]
  }
  function during(e: PointerEvent) {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    const dx = e.clientX - d.start.x, dy = e.clientY - d.start.y
    if (!d.moved && Math.hypot(dx, dy) <= 4) return
    d.moved = true
    if (d.kind === 'pan') setPose({ ...d.pose, x: d.pose.x + dx, y: d.pose.y + dy })
    else if (d.kind === 'move') setMoving(shifted(e, d))
    else {
      const point = world(e)
      setWire({ from: d.point!, to: point, over: under(point) })
    }
  }
  function finish(e: PointerEvent) {
    const d = drag.current
    if (!d || e.pointerId !== d.pointer) return
    drag.current = null; setWire(undefined); setMoving(undefined)
    if (!d.moved || e.type === 'pointercancel') return
    ignoreClick.current = true
    if (d.kind === 'move') {
      setPose(d.pose)
      const operations: Operations = []
      shifted(e, d).forEach((p, pageId) => {
        if (p !== base.get(pageId)) operations.push({ op: 'page.update', pageId, patch: { flowPosition: p } })
      })
      if (operations.length) void perform(() => onEdit(operations))
    } else if (d.kind !== 'pan') {
      const id = under(world(e)), edge = d.edge
      if (!id) return
      if (d.kind === 'add') create(d.id, id)
      else if (edge) {
        chooseEdge(edge)
        if (d.kind === 'from') setDraft({ from: id, moving: true, to: edge.to })
        else if (id !== edge.to) {
          if (edge.shared > 1 || edge.program === 'camera') setDraft({ from: edge.from, sourceId: edge.sourceId, to: id, retarget: true })
          else write({ from: edge.from, edgeId: edge.id, to: id })
        }
      }
    }
  }
  function resetLayout() {
    const ops: Operations = pages.filter(p => p.flowPosition).map(p => ({
      op: 'page.update', pageId: p.id, patch: { flowPosition: null },
    }))
    if (ops.length) void perform(async () => { await onEdit(ops); setPose(undefined) })
  }
  function zoom(factor: number, x = space.w / 2, y = space.h / 2) {
    setPose(zoomFlow(camera, { x, y }, factor))
  }
  function listConnections(label: string, rows: FlowEdge[]) {
    return !!rows.length && <section><strong>{label} · {rows.length}</strong>
      {rows.map(e => <button type="button" key={e.id} className="glx-flow-link" data-selected={e === selected}
        onClick={() => afterRoute(() => { chooseEdge(e); focus([e.from, e.to ?? '']) })}>
        {e.from === page.id ? <ArrowUpRight size={15}/> : <ArrowDownLeft size={15}/>}
        <span><b>{gesture(e)}</b><small>{e.disabled && '已停用 · '}{pageById.get(e.from)?.title} → {destination(e)}</small></span>
      </button>)}
    </section>
  }
  function showRoute(line: RouteLine) {
    if (line.edge) chooseEdge(line.edge)
    else if (line.step !== undefined) inspectStep(line.step)
  }
  const connected = selected ? edges.filter(e => e.id !== selected.id && (e.sourceId === selected.sourceId ||
    e.from === selected.from && e.to === selected.to || e.from === selected.to && e.to === selected.from)) : []
  return <section ref={root} className="glx-flow" aria-label="编排树" data-details={showDetails}
    data-wide={wide} data-outline={showOutline} aria-busy={busy}
    onKeyDown={e => {
      if ((e.target as HTMLElement).closest('input,select,textarea,[contenteditable]')) return
      if (e.key === 'Escape') {
        e.stopPropagation()
        if (!wide && showOutline) setOutline(false)
        else if (draft || selected || pendingStart) resetSelection()
        else if (showDetails) setDetails(false)
        else afterRoute(onClose)
      } else if (e.key === 'Delete' && selected?.canRemove && !readOnly) {
        e.stopPropagation(); e.preventDefault()
        write({ from: selected.from, edgeId: selected.id, remove: true })
      }
    }}>
    <div className="glx-flow-bar">
      <strong>编排树</strong>
      <button type="button" aria-expanded={showOutline} title="页序与章节" aria-label="页序与章节"
        onClick={() => setOutline(!showOutline)}><ListTree size={16}/><span>页序与章节</span></button>
      <label><Search size={15}/><input value={search} aria-label="搜索页面与互动" placeholder="搜索页面与互动"
        onKeyDown={e => { if (e.key === 'Escape') { setSearch(''); e.stopPropagation() } }}
        onChange={e => setSearch(e.target.value)} /></label>
      <div className="glx-flow-tabs">{(['全部', '来路', '去向', '断线', '路线', '本次经过'] as const).map(v =>
        <button key={v} type="button" aria-pressed={v === view} onClick={() => afterRoute(() => switchView(v))}>{v}</button>)}</div>
      <button type="button" onClick={() => setDetails(!showDetails)} className="glx-flow-collapse" title={routing ? '管理路线' : '查看互动'}>
        <ListFilter size={16}/>
      </button>
      <button type="button" onClick={() => afterRoute(onClose)} title="返回原来的画布与选区"><X size={15}/>返回画布</button>
    </div>
    {term && <div className="glx-flow-search">
      {results.map(p => <button type="button" key={p.id} onClick={() => {
        afterRoute(() => { setView('全部'); selectPage(p.id); focus([p.id]) })
      }}>{number(p.id)} · {p.title}</button>)}
      {listConnections('互动', resultsEdges)}
      {!results.length && !resultsEdges.length && <p>未找到页面或互动</p>}
    </div>}
    <div className="glx-flow-main">
      <GlxFlowOutline deck={project.deck} current={page.id} entryId={entry.id} select={id => {
        if (!wide) setOutline(false)
        afterRoute(() => { setView('全部'); selectPage(id); focus([id]) })
      }} focus={ids => {
        if (!wide) setOutline(false)
        afterRoute(() => { resetSelection(); setView('全部'); setDetails(false); focus(ids) })
      }}/>
      {routing && <GlxFlowRoutes project={project} pageId={page.id} routeId={props.routeId} onRoute={props.onRoute}
        editorRef={routeEditor} onDirtyChange={dirty => { routeDirty.current = dirty; props.onDirtyChange?.(dirty) }}
        onPresentRoute={props.onPresentRoute} onLocateCamera={props.onLocateCamera} onStop={props.onStop}
        stopIndex={props.stopIndex} onEdit={onEdit} readOnly={readOnly} onError={onError} onDetails={setDetails}/>}
      <div className="glx-flow-field" hidden={routing}>
        <div ref={viewport} className="glx-flow-viewport"
          onClickCapture={e => { if (ignoreClick.current) { e.preventDefault(); e.stopPropagation(); ignoreClick.current = false } }}
          onPointerDown={e => { if (!(e.target as Element).closest('button,.glx-flow-node,[data-edge]')) start(e, 'pan') }}
          onPointerMove={during} onPointerUp={finish} onPointerCancel={finish}
          onClick={e => { if (!(e.target as Element).closest('button,.glx-flow-node,[data-edge]')) {
            if (!wide) setOutline(false)
            resetSelection(); setDetails(false); setSearch('')
          } }}
          onWheel={e => { const r = e.currentTarget.getBoundingClientRect()
            zoom(e.deltaY > 0 ? .88 : 1 / .88, e.clientX - r.left, e.clientY - r.top) }}>
          <div className="glx-flow-world" data-zoom={camera.zoom}
            style={{ transform: `translate(${camera.x}px,${camera.y}px) scale(${camera.zoom})` }}>
            <svg className="glx-flow-lines" aria-hidden>{routes.map(({ line, i, geometry }) =>
              <g key={JSON.stringify([line.from, line.to])} data-edge={line.edge?.id ?? 'trail'} data-chosen={i >= 0}
                data-from={line.from} data-to={line.to}
                data-muted={!observing && i < 0 && line.from !== page.id && line.to !== page.id}
                data-observed={observing} data-disabled={line.edge?.disabled} onClick={() => showRoute(line)}>
                <title>{line.label}</title>
                <path d={geometry.path} fill="none" stroke="transparent" strokeWidth={19} pointerEvents="stroke"/>
                <path d={geometry.path} fill="none" stroke="currentColor" strokeWidth={i >= 0 ? 3 : 2}/>
              </g>)}</svg>
            {pages.map((p, index) => {
              const pos = positions.get(p.id)!
              const related = edges.filter(e => e.from === p.id)
              const cameras = project.canvas.cameras.filter(c => c.pageId === p.id)
              const chapter = p.chapterPath?.at(-1) ?? p.chapter
              return <div key={p.id} className="glx-flow-node" data-flow-page={p.id} data-source-path={p.path}
                data-current={p.id === page.id || selectedPages.includes(p.id)} data-drop={wire?.over === p.id}
                data-start={pendingStart === p.id} data-target={selected?.to === p.id}
                style={{ left: pos.x, top: pos.y, width: card.w, height: card.h }}>
                <button className="glx-flow-thumb" type="button" title={p.title + ' · 双击编辑，拖动排布'} aria-label={'查看页面 · ' + p.title}
                  onPointerDown={e => start(e, 'move', p.id)} onClick={e => selectPage(p.id, e)} onDoubleClick={() => onOpenPage(p.id)}>
                  <span className="glx-flow-heading"><small>{index + 1}</small><b>{p.title}</b>
                    {entry.id === p.id && <Flag size={13} aria-label="入口页"/>}</span>
                  <GlxPageThumbnail page={p} project={project}/>
                </button>
                <div className="glx-flow-summary">
                  <span>{chapter}</span>
                  {!!cameras.length && <button type="button" title="查看镜头" onClick={() => selectPage(p.id)}><Camera size={12}/>{cameras.length}</button>}
                  <button type="button" onClick={() => selectPage(p.id)} title="展开本页互动"><Zap size={12}/>{related.length} 条互动</button>
                </div>
                {!readOnly && !observing && <button className="glx-flow-port" type="button" title="拖到目标页，或点击后选择目标页"
                  aria-label={'从' + p.title + '连线'} onPointerDown={e => start(e, 'add', p.id, { x: pos.x + card.w, y: pos.y + 16 })}
                  onClick={() => {
                    if (pendingStart) create(pendingStart, p.id)
                    else { selectPage(p.id); setPending(p.id); setDetails(false) }
                  }}><Plus size={15}/></button>}
              </div>
            })}
            {routes.map(({ line, lines, i, geometry: g }) => {
              const edge = line.edge
              return <div className="glx-flow-route" data-from={line.from} data-to={line.to} data-chosen={i >= 0}
                data-edge={edge?.id ?? 'trail'}
                data-muted={!observing && i < 0 && line.from !== page.id && line.to !== page.id}
                data-observed={observing} data-disabled={edge?.disabled} key={JSON.stringify([line.from, line.to])}>
                {g.label && <div className="glx-flow-caption" style={{ left: g.label.x, top: g.label.y }}>
                  <button type="button" className="glx-flow-trigger" title={line.label} onClick={() => showRoute(line)}>
                    {observing ? <Route size={13}/> : <MousePointer2 size={13}/>}<span>{line.label}</span>
                  </button>
                  {lines.length > 1 && <button type="button" title="切换同一对页面间的连接"
                    onClick={() => showRoute(lines[(Math.max(0, i) + 1) % lines.length])}>
                    {lines.some(item => item.from !== line.from) && '↔ '}{lines.length} 条 <ChevronRight size={12}/></button>}
                </div>}
                {(['from', 'to'] as const).map(end => {
                  const origin = end === 'from', p = origin ? g.a : g.b, handle = !readOnly && edge && !edge.readonly && (!origin || edge.canMove)
                  return <button key={end} type="button" data-end={end} data-handle={!!handle}
                    title={handle ? origin ? '拖动改变触发来源' : '拖动改接目标页' : '查看连接'}
                    style={{ left: p.x, top: p.y }} onClick={() => showRoute(line)}
                    onPointerDown={e => { if (handle) start(e, end, edge.from, origin ? g.b : g.a, edge) }}>
                    {!origin && <ChevronRight size={13} strokeWidth={3} style={{ transform: 'rotate(' + g.angle + 'deg)' }}/>}
                  </button>
                })}
              </div>
            })}
            {wire && <svg className="glx-flow-wire" aria-hidden>
              <line x1={wire.from.x} y1={wire.from.y} x2={wire.to.x} y2={wire.to.y}
                stroke="var(--accent)" strokeDasharray="5 4" strokeWidth={2}/>
              <circle cx={wire.to.x} cy={wire.to.y} r={5} fill="var(--accent)"/>
            </svg>}
          </div>
        </div>
        <div className="glx-flow-foot">
          <button type="button" title="缩小编排图" onClick={() => zoom(.83)}><Minus size={14}/></button>
          <button type="button" onClick={() => setPose(fit())} title="适配全部">{Math.round(camera.zoom * 100)}%</button>
          <button type="button" title="放大编排图" onClick={() => zoom(1 / .83)}><Plus size={14}/></button>
          <button type="button" title="适配编排图" onClick={() => setPose(fit())}><Scan size={15}/></button>
          <button type="button" title="聚焦选择" onClick={() => focus(selected?.to ? [active, selected.to] : [active])}><Crosshair size={15}/></button>
          {prior && <button type="button" title="返回原视野" onClick={() => { setPose(prior); setPrior(undefined) }}><ChevronLeft size={16}/></button>}
          {!readOnly && pages.some(p => p.flowPosition) && <button type="button" title="自动排列" onClick={resetLayout}><LayoutGrid size={15}/></button>}
          <span>{pendingStart ? '点选目标页' : observing ? '按本次实际到达顺序显示' : '拖动卡片排布 · 从 ＋ 连到目标页'}</span>
          {pendingStart && <button type="button" onClick={() => setPending(undefined)}>取消连线</button>}
        </div>
      </div>
      <aside className="glx-flow-inspector" aria-label="编排详情" hidden={routing}>
        {view === '断线' ? <>
          {broken.length ? listConnections('断线', broken) : <p>未发现目标缺失的互动。</p>}
        </> : observing ? <><strong>本次经过 · {trail.length}</strong>
          {!trail.length && <p>试运行并实际跳转后，在这里查看经过的页面。</p>}
          {trail.map((t, i) => <button type="button" key={i} className="glx-flow-link" data-selected={i === step}
            onClick={() => inspectStep(i)}>
            <small>{i + 1}</small><span><b>{pageById.get(t.from)?.title ?? t.from} → {pageById.get(t.to)?.title ?? t.to}</b>
              <small>{t.label || '实际到达'}</small></span>
          </button>)}
          {trail[step] && <button type="button" onClick={() => onOpenPage(trail[step].from)}>定位经过的来源页</button>}
          {trail[step] && edges.some(e => e.id === trail[step].edgeId) && <button type="button"
            onClick={() => chooseEdge(edges.find(e => e.id === trail[step].edgeId)!)}>查看对应互动</button>}
        </> : draft || selected ? <>
          <GlxFlowConnection key={JSON.stringify([selected?.id, draft, selected?.to, selected?.trigger, selected?.cameraId, selected?.stateId,
            selected?.target, selected?.dropBlockId, selected?.seconds, selected?.name, selected?.back, selected?.threshold, selected?.waitMs])}
            edges={edges} onExisting={chooseEdge}
            project={project} sources={sources} draft={draft} edge={selected} onWrite={write} onOpenSource={onOpenSource}
            onOpenTrigger={props.onOpenTrigger}
            onFocus={() => selected && focus([selected.from, selected.to ?? ''])}
            onClose={resetSelection} onPlay={onPlay} busy={busy} readOnly={readOnly}
            onCopy={() => setDraft({ from: page.id, copy: true, to: selected?.to })}/>
          {!draft && listConnections('相关连接', connected)}
        </> : <>
          <div className="glx-flow-row"><strong>{number(page.id)} · {page.title}</strong>
            <button type="button" onClick={() => onOpenPage(page.id)}><ArrowUpRight size={14}/>编辑此页</button>
          </div>
          <div className="glx-flow-tools">
            {!readOnly && <button type="button" className="glx-flow-primary" onClick={() => create(page.id)}><Plus size={14}/>添加连接</button>}
            {onPlay && <button type="button" onClick={() => onPlay(page.id)}><Play size={14}/>从此处试走</button>}
          </div>
          {view !== '来路' && listConnections('去向和页内互动', outgoing)}
          {view !== '去向' && listConnections('来路', incoming)}
          {!incoming.length && !outgoing.length && <p>此页没有可确认的互动连接。</p>}
          {!!source.length && <details><summary>触发对象与出口 · {source.length}</summary>
            {source.map(s => <button type="button" key={s.id} className="glx-flow-link" title={s.path}
              disabled={!!s.issue || readOnly} onClick={() => {
                const edge = outgoing.find(e => e.sourceId === s.id)
                if (edge) chooseEdge(edge)
                else create(page.id, undefined, s.id)
              }}><span><b>{s.source}</b><small>{s.issue || s.path}</small></span></button>)}
          </details>}
          {project.canvas.cameras.some(c => c.pageId === page.id) && <section><strong>本页镜头</strong>
            {project.canvas.cameras.filter(c => c.pageId === page.id).map(c =>
              <button key={c.id} type="button" className="glx-flow-link" onClick={() => props.onLocateCamera ? props.onLocateCamera(c.id) : onOpenPage(page.id, c.blockId)}>
                <Camera size={15}/>{c.name}</button>)}</section>}
          {onOpenSource && <button type="button" className="glx-flow-path" onClick={() => onOpenSource(page.path, page.id)}>
            <FileCode2 size={14}/><span>{page.path}</span></button>}
        </>}
      </aside>
    </div>
  </section>
}
