import { ChevronLeft, ChevronRight, RotateCcw, SkipForward, X } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { blocksForPage, blockVisibleForReader, cameraRoute, entryPage, type ProjectData } from '../../core/v2/guolingProject'
import { cancelPlacementClicks } from '../../shared/workbench/glxPlacementAction'
import { presentationProjection as projection, type PresentationKeys } from '../../shared/workbench/glxPresentation'
import { GlxRemote } from './GlxRemote'
import { GlxTeacher } from './GlxTeacher'
import './GlxPresenter.css'

type Route = NonNullable<ProjectData['canvas']['routes']>[number]
type Visit = { stateId?: string; live: Set<string> }
type Session = { projectId: string; routeId: string; index: number; count: number; visits: Map<string, Visit>; runKey?: number }
type Options = {
  project?: ProjectData; root: RefObject<HTMLElement | null>; preview: boolean; paused?: boolean; runKey?: number
  pageId?: string; cameraId?: string; stateId?: string; onRoute(id?: string): void; onStop?(index: number): void
  onPage(id: string): void; camera(id?: string): void; scene(id?: string): void; report(message: string): void
  onTurn?(id: string, step: 1 | -1): void
  begin(run: () => void): void
}

// Project just the declared stops. Rewinding never clicks a program control,
// resets an iframe, invokes an arbitrary script or changes the saved project.
function stops(project: ProjectData, route: Route) {
  const cameras = new Map(project.canvas.cameras.map(item => [item.id, item]))
  return route.stops.map(stop => ({ ...stop, camera: cameras.get(stop.cameraId), items: stop.revealBlockIds ?? [] }))
}

/** Keep manual moves separate from the trial's successful navigation history. */
export function useGlxPresenter({ project, root, preview, paused, runKey, pageId, cameraId, stateId,
  onRoute, onStop, onPage, onTurn, camera, scene, report, begin }: Options) {
  const [session, setSession] = useState<Session>()
  const group = useRef<HTMLDivElement>(null)
  const config = useRef<PresentationKeys>({ enabled: false, mode: 'step' })
  const current = session && project && session.projectId === project.manifest.projectId && session.runKey === runKey
    ? cameraRoute(project, session.routeId) : undefined
  const route = current?.stops.length ? current : undefined
  const steps = project && route ? stops(project, route) : []
  const index = session?.index ?? 0
  const stop = steps[index]
  const count = Math.min(session?.count ?? 0, stop?.items.length ?? 0)
  const active = !!route && !!stop
  const atStop = active && pageId === stop.camera?.pageId && cameraId === stop.cameraId
  const end = () => setSession(undefined)
  useEffect(() => {
    if (!active || !preview && !paused) setSession(undefined)
  }, [active, preview, paused])
  useEffect(() => {
    if (active && preview && document.activeElement === document.body) group.current?.focus({ preventScroll: true })
  }, [active, preview])

  function visit(id: string, position: number, revealed = 0, starting = false) {
    if (!project) return
    const selected = cameraRoute(project, id)
    const order = selected ? stops(project, selected) : []
    const step = order[position], target = step?.camera
    if (!target) return report('这个停靠点已失效，请重新选择镜头。')
    const visits = new Map(session?.visits)
    if (pageId && visits.has(pageId)) visits.set(pageId, { ...visits.get(pageId)!, stateId })
    const previous = visits.get(target.pageId)
    const state = target.pageId === pageId ? stateId : previous?.stateId
    const named = project.canvas.states.find(item => item.pageId === target.pageId &&
      (state === undefined ? item.initial : item.id === state))
    const { shownBlockIds, hiddenBlockIds } = projection(order, position, revealed)
    const visible = blocksForPage(project, target.pageId).filter(item => shownBlockIds.includes(item.id) ||
      !hiddenBlockIds.includes(item.id) && blockVisibleForReader(item, named)).map(item => item.id)
    if (target.blockId && !visible.includes(target.blockId))
      return report('镜头“' + target.name + '”的目标当前不可见，请先显示目标或换一个停靠点。')
    visits.set(target.pageId, { stateId: state, live: new Set([...previous?.live ?? [], ...visible]) })
    const apply = () => {
      if (root.current) cancelPlacementClicks(root.current)
      if (starting && cameraRoute(project)?.id !== id) onRoute(id)
      if (target.pageId !== pageId) { onPage(target.pageId); scene(named?.id) }
      if (target.id !== cameraId) camera(target.id)
      onStop?.(position)
      setSession({ projectId: project.manifest.projectId, runKey, routeId: id, index: position, count: revealed, visits })
    }
    if (starting) begin(apply)
    else apply()
  }
  function start(id: string, position = 0) {
    if (!project || !cameraRoute(project, id)?.stops[position]) return report('请先为讲解路线添加停靠点。')
    visit(id, position, 0, true)
  }

  const move = (n: number, shown = 0) => visit(route!.id, n, shown)
  const previous = () => count ? move(index, count - 1) : index > 0 && move(index - 1, steps[index - 1].items.length)
  const next = () => count < stop.items.length ? move(index, count + 1) : index + 1 < steps.length && move(index + 1)
  const first = () => {
    let n = index
    while (n && steps[n - 1].camera?.pageId === stop.camera?.pageId) n--
    move(n)
  }
  const skip = steps.findIndex((item, n) => n > index && item.camera?.pageId !== stop?.camera?.pageId)
  const turn = (step:number, byPage:boolean) => {
    if (!active) {
      const pages = project?.deck.pages ?? []
      const page = pages[pages.findIndex(item => item.id === pageId) + step]
      if (page) (onTurn ?? onPage)(page.id, step < 0 ? -1 : 1)
    } else if (!atStop) report('请先回到讲解位置。')
    else if (!byPage) step < 0 ? previous() : next()
    else if (step > 0) { if (skip >= 0) move(skip) }
    else {
      let n = index
      while (n && steps[n - 1].camera?.pageId === stop.camera?.pageId) n--
      if (n) move(n - 1, steps[n - 1].items.length)
    }
  }
  const disabled = active ? {
    previous: !atStop || !index && !count,
    next: !atStop || index + 1 === steps.length && count >= stop.items.length,
    replay: !atStop || !count && steps[index - 1]?.camera?.pageId !== stop.camera?.pageId,
    skip: !atStop || skip < 0,
  } : undefined
  const remote = preview && project && <>
    <GlxRemote root={root} config={config.current} turn={turn} />
    {project.deck.teacher && pageId && <GlxTeacher root={root} deck={project.deck} pageId={pageId}
      disabled={disabled} act={(key,id) => {
        if (key === 'previous' || key === 'next') return turn(key === 'previous' ? -1 : 1,false)
        if (key === 'replay') return first()
        if (key === 'skip') return turn(1,true)
        end()
        onPage(id ?? entryPage(project).id)
      }} />}
  </>
  const controls = preview && active && route && <div className="glx-presenter" ref={group} tabIndex={0}
    role="group" aria-label="讲解路线" title="聚焦讲解栏后可用左右方向键或 PageUp、PageDown"
    onPointerDown={event => {
      if (document.activeElement instanceof HTMLIFrameElement && (event.target as Element).closest('button'))
        event.preventDefault()
    }}
    onKeyDown={event => {
      if (!atStop || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.metaKey ||
          event.ctrlKey || event.shiftKey || (event.target as Element).closest('select,input,textarea,[contenteditable]')) return
      const back = event.key === 'ArrowLeft' || event.key === 'PageUp'
      if (!back && event.key !== 'ArrowRight' && event.key !== 'PageDown') return
      event.preventDefault()
      event.stopPropagation()
      if (back) previous()
      else next()
    }}>
    <strong title={route.name}>{route.name}</strong>
    <button title="上一步" aria-label="上一步" disabled={disabled?.previous} onClick={previous}><ChevronLeft /></button>
    <select aria-label="定位停靠点" value={index} onChange={event => move(Number(event.target.value))}>
      {steps.map((step, n) => <option key={n} value={n}>{n + 1}/{steps.length}　{step.label || step.camera?.name || '镜头已失效'}</option>)}
    </select>
    {atStop && !!stop.items.length && <span role="status">展开 {count}/{stop.items.length}</span>}
    <button title="下一步" aria-label="下一步" disabled={disabled?.next}
      onClick={next}><ChevronRight /></button>
    {atStop ? <>
      <button disabled={disabled?.replay}
        title="回到本页开头，保留作答和程序现场" onClick={first}><RotateCcw />重播本页</button>
      <button disabled={disabled?.skip} title="跳过本页剩余停靠点" onClick={() => move(skip)}><SkipForward />跳过本页</button>
    </> : <button onClick={() => move(index, count)}>回到讲解位置</button>}
    <button onClick={end} title="结束讲解，留在当前画面"><X />结束讲解</button>
  </div>
  return {
    start, end, remote, controls: controls || null, pages: active && session ? [...session.visits.keys()] : [],
    isLive: (id: string, block?: string) => active && !!session &&
      (block ? session.visits.get(id)?.live.has(block) === true : session.visits.has(id)),
    ...atStop && preview ? projection(steps, index, count) : { hiddenBlockIds: undefined, shownBlockIds: undefined },
  }
}
