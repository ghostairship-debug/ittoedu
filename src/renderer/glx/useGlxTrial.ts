import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { PageTurn } from './glxPageSessions'
import { blocksForPage, blockVisibleForReader, type ProjectData } from '../../core/v2/guolingProject'
import { mayKeepRunning } from '../../shared/html/v2/glxGesturePreview'
import { canClickPlacement, cancelPlacementClicks, listenPlacementGestures, pausePlacementClicks, runPlacementClick } from '../../shared/workbench/glxPlacementAction'
import { createGlxHistory, type resolveGlxNavigation } from './glxNavigation'
import type { GlxTrailStep } from './glxPathCheck'

type Command = Parameters<typeof resolveGlxNavigation>[3]
type Props = {
  root: RefObject<HTMLElement | null>; active: boolean; paused?: boolean; revision?: number; project?: ProjectData
  pageId?: string; stateId?: string; cameraId?: string; onPage(id: string, turn?: PageTurn): void; onPause?(): void
  scene(id?: string): void; camera(id?: string): void; report(issue: string): void
  setPreviewRun(run: (value: number) => number): void
}

/** Author navigation never pushes history. Pausing a run keeps its actual return path. */
export function useGlxTrial({ root, active, paused, revision, project, pageId, stateId, cameraId,
  onPage, onPause, camera, scene, report, setPreviewRun }: Props) {
  const [feedback, setFeedback] = useState('')
  const unmanaged = useMemo(() => {
    if (!paused || !pageId || !project) return false
    const page = project.deck.pages.find(p => p.id === pageId)
    if (!page) return false
    const state = project.canvas.states.find(s => s.pageId === pageId && (stateId ? s.id === stateId : s.initial))
    const blocks = blocksForPage(project, pageId).filter(b => blockVisibleForReader(b, state))
    return [page, ...blocks].some(({ path }) => {
      const file = project.files[path]
      return /\.html?$/i.test(path) && typeof file === 'string' && mayKeepRunning(file)
    })
  }, [paused, pageId, project, stateId])
  const [trail, setTrail] = useState<GlxTrailStep[]>([])
  const history = useMemo(() => createGlxHistory(project?.deck.variables),
    [project?.manifest.projectId, JSON.stringify(project?.deck.variables)])
  const held = useRef<ReturnType<typeof pausePlacementClicks> | undefined>(undefined)
  const release = useCallback(() => { held.current?.(); held.current = undefined }, [])
  useEffect(() => release, [history, release])
  const reset = useCallback(() => {
    release()
    if (root.current) cancelPlacementClicks(root.current)
    history.clear()
    setFeedback('')
    setTrail(previous => previous.length ? [] : previous)
  }, [history, release, root])
  useEffect(() => {
    // A patch invalidates reachability evidence, but does not erase a paused visitor's path.
    setTrail(previous => previous.length ? [] : previous)
  }, [revision, history])
  // A delayed placement may complete after edits. Resolve against the current
  // page and the same connected sender, without replaying the original click.
  const finish = useRef<((event: MessageEvent, command: Command) => void) | undefined>(undefined)
  const controlled = useRef(new Set<HTMLIFrameElement>())
  useLayoutEffect(() => {
    if (!active) return
    const frames = controlled.current
    return () => {
      for (const frame of frames) frame.contentWindow?.postMessage({ type: 'glx.ppt.release' }, '*')
      frames.clear()
    }
  }, [active])
  useLayoutEffect(() => {
    const owner = root.current
    if (!active || !project || !pageId || !owner) return
    const navigate = (event: MessageEvent, completed?: Command) => {
      const value = event.data
      if (!['glx.navigate','glx.office.active','glx.branch','glx.ppt.step','glx.variable','glx.trial.escape'].includes(value?.type)) return
      const frames = Array.from(owner.querySelectorAll<HTMLIFrameElement>('.glx-frame')).filter(frame =>
        !frame.closest('[hidden],[inert]') && !frame.dataset.stale)
      const sender = frames.find(frame => frame.contentWindow === event.source)
      if (!sender) return
      if (value.type === 'glx.trial.escape') {
        if (sender === document.activeElement && onPause) {
          // An inert iframe can still hold keyboard focus after the switch.
          sender.closest<HTMLElement>('.glx-surface-viewport')?.focus({ preventScroll: true })
          onPause()
        }
        return
      }
      if (value.type === 'glx.variable') return history.variable(event)
      const holder = sender.closest<HTMLElement>('[data-block-id]')
      const block = holder?.dataset.blockId
      if (value.type === 'glx.ppt.step') {
        const port = event.ports[0]
        if (!port) return
        const slide = blocks.find(b => b.id === value.blockId && /\.pptx$/i.test(b.path))
        const target = slide && frames.find(frame =>
          frame.title === slide.path && frame.closest<HTMLElement>('[data-block-id]')?.dataset.blockId === slide.id)
        if (!target?.contentWindow) return port.postMessage(false)
        controlled.current.add(target)
        target.contentWindow.postMessage({ type: value.type, step: value.step, restore: value.restore }, '*', [port])
        return
      }
      if (value.type === 'glx.office.active') {
        if (Number.isSafeInteger(value.index) && value.index >= 0) sender.dataset.officePage = String(value.index)
        if (block && /\.pptx$/i.test(sender.title))
          for (const frame of frames) if (/\.html?$/i.test(frame.title))
            frame.contentWindow?.postMessage({ type: 'glx.ppt.ready', blockId: block }, '*')
        return
      }
      if (value.type === 'glx.branch') {
        if (!Number.isSafeInteger(value.branch)) return
        const reason = typeof value.reason === 'string' ? value.reason.trim() : ''
        setFeedback(value.branch < 0 ? reason || '条件未满足，可调整后重试'
          : '命中分支 ' + (value.branch + 1) + (reason ? ' · ' + reason : ''))
        return
      }
      if (!completed && value.placement === true) {
        const placed = blocksForPage(project, pageId).find(b => b.id === block)
        if (holder && placed?.onClick && !placed.onClick.disabled && canClickPlacement(placed.path))
          runPlacementClick(holder, placed.onClick, target => finish.current?.(event, target))
        return
      }
      const input = ['mouse','pen','touch','keyboard'].includes(value.input) ? value.input as string : undefined
      const outlet = typeof value.outlet === 'string' ? value.outlet : undefined
      let issue: string | undefined
      let commit: ((ok:boolean) => void) | undefined
      const destination = history.resolve(project, pageId, stateId, cameraId, completed ?? value, block,
        (message: string) => { issue = message; report(message) }, done => { commit = done })
      const hop: GlxTrailStep = {
        sourceSlot: Number.isSafeInteger(value.sourceSlot) ? value.sourceSlot : undefined,
        branch: Number.isSafeInteger(value.branch) ? value.branch : undefined,
        action: Number.isSafeInteger(value.action) ? value.action : undefined,
        dropTarget: typeof value.dropTarget === 'string' ? value.dropTarget : undefined,
        stateId: destination?.stateId, back: (completed ?? value).back === true,
        selector: typeof value.selector === 'string' ? value.selector : undefined,
        trigger: typeof value.trigger === 'string' ? value.trigger : undefined, from: pageId, to: destination?.pageId ?? pageId, cameraId: destination?.cameraId,
        input, outlet, blockId: block, placement: value.placement === true, label: outlet ?? (value.placement === true ? '操作放置' : undefined),
        issue: destination ? undefined : issue ?? '这次操作未到达目标' }
      setTrail(previous => [...previous, hop])
      if (!destination) return
      cancelPlacementClicks(owner)
      if (destination.restart) { reset(); setPreviewRun(run => run + 1) }
      const step = (completed ?? value).step
      if (destination.reset) onPage(destination.pageId, { relative: step === 1 || step === -1 ? step : undefined, finish: ok => {
        commit?.(ok)
        if (!ok) setTrail(previous => previous.map(item => item === hop
          ? { ...item, to: pageId, issue: '目标页未确认进入' } : item))
      } })
      else commit?.(true)
      if (destination.stateId !== undefined) scene(destination.stateId)
      if (destination.cameraId !== undefined) camera(destination.cameraId)
    }
    finish.current = navigate
    const blocks = blocksForPage(project, pageId)
    held.current?.((item, action) => {
      if (item.closest('[hidden],[inert]')) return false
      const placed = blocks.find(b => b.id === item.dataset.blockId)
      return !!placed && canClickPlacement(placed.path) && JSON.stringify(placed.onClick) === JSON.stringify(action)
    })
    held.current = undefined
    window.addEventListener('message', navigate)
    const stop = listenPlacementGestures(owner, blocks, navigate)
    return () => {
      stop()
      window.removeEventListener('message', navigate)
      finish.current = undefined
      held.current = pausePlacementClicks(owner)
    }
  }, [active, project, pageId, onPage, onPause, stateId, cameraId, history, report, scene, camera, setPreviewRun, root, reset])
  const canVisit = useCallback((id: string) => {
    if (!active || !project || !pageId) return true
    const issue = history.leaving(project, pageId, stateId).blocked(id)
    if (issue) report(issue)
    return !issue
  }, [active, project, pageId, stateId, history, report])
  function follow(id:string, arrived:boolean) {
    if (!active || !project || !pageId) {
      onPage(id, { follow:arrived })
      return true
    }
    let commit: ((ok:boolean) => void) | undefined
    if (!history.resolve(project, pageId, stateId, cameraId, { pageId: id }, undefined, report, done => { commit = done })) return false
    onPage(id, { follow:arrived, finish:ok => {
      commit?.(ok)
      setTrail(previous => [...previous, { from:pageId, to:ok ? id : pageId, label:'网页翻页',
        issue:ok ? undefined : '目标页未确认进入' }])
    } })
    return true
  }
  return { trail, reset, feedback, unmanaged, canVisit, follow }
}
