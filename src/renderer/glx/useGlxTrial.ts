import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { blocksForPage, blockVisibleForReader, type ProjectData } from '../../core/v2/guolingProject'
import { mayKeepRunning } from '../../shared/html/v2/glxGesturePreview'
import { canClickPlacement, cancelPlacementClicks, listenPlacementGestures, pausePlacementClicks, runPlacementClick } from '../../shared/workbench/glxPlacementAction'
import { createGlxHistory, type resolveGlxNavigation } from './glxNavigation'

type Hop = {
  from: string; to: string; input?: string; label?: string; cameraId?: string; issue?: string
  blockId?: string; outlet?: string; placement?: boolean; selector?: string; trigger?: string
}
type Command = Parameters<typeof resolveGlxNavigation>[3]
type Props = {
  root: RefObject<HTMLElement | null>; active: boolean; paused?: boolean; revision?: number; project?: ProjectData
  pageId?: string; stateId?: string; cameraId?: string; onPage(id: string): void
  scene(id?: string): void; camera(id?: string): void; report(issue: string): void
  setPreviewRun(run: (value: number) => number): void
}

/** Author navigation never pushes history. Pausing a run keeps its actual return path. */
export function useGlxTrial({ root, active, paused, revision, project, pageId, stateId, cameraId,
  onPage, camera, scene, report, setPreviewRun }: Props) {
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
  const [trail, setTrail] = useState<Hop[]>([])
  const history = useMemo(() => createGlxHistory(), [project?.manifest.projectId])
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
  useLayoutEffect(() => {
    const owner = root.current
    if (!active || !project || !pageId || !owner) return
    const navigate = (event: MessageEvent, completed?: Command) => {
      const value = event.data
      if (!['glx.navigate','glx.office.active','glx.branch'].includes(value?.type)) return
      const sender = Array.from(owner.querySelectorAll<HTMLIFrameElement>('.glx-frame')).find(frame =>
        frame.contentWindow === event.source && !frame.closest('[hidden],[inert]') && !frame.dataset.stale)
      if (!sender) return
      if (value.type === 'glx.office.active') {
        if (Number.isSafeInteger(value.index) && value.index >= 0) sender.dataset.officePage = String(value.index)
        return
      }
      if (value.type === 'glx.branch') {
        if (!Number.isSafeInteger(value.branch)) return
        const reason = typeof value.reason === 'string' ? value.reason.trim() : ''
        setFeedback(value.branch < 0 ? reason || '条件未满足，可调整后重试'
          : '命中分支 ' + (value.branch + 1) + (reason ? ' · ' + reason : ''))
        return
      }
      const holder = sender.closest<HTMLElement>('[data-block-id]')
      const block = holder?.dataset.blockId
      if (!completed && value.placement === true) {
        const placed = blocksForPage(project, pageId).find(b => b.id === block)
        if (holder && placed?.onClick && !placed.onClick.disabled && canClickPlacement(placed.path))
          runPlacementClick(holder, placed.onClick, target => finish.current?.(event, target))
        return
      }
      const input = ['mouse','pen','touch','keyboard'].includes(value.input) ? value.input as string : undefined
      const outlet = typeof value.outlet === 'string' ? value.outlet : undefined
      let issue: string | undefined
      const destination = history.resolve(project, pageId, stateId, cameraId, completed ?? value, block,
        (message: string) => { issue = message; report(message) })
      const hop: Hop = {
        selector: typeof value.selector === 'string' ? value.selector : undefined,
        trigger: typeof value.trigger === 'string' ? value.trigger : undefined, from: pageId, to: destination?.pageId ?? pageId, cameraId: destination?.cameraId,
        input, outlet, blockId: block, placement: value.placement === true, label: outlet ?? (value.placement === true ? '操作放置' : undefined),
        issue: destination ? undefined : issue ?? '这次操作未到达目标' }
      setTrail(previous => [...previous, hop])
      if (!destination) return
      cancelPlacementClicks(owner)
      if (destination.restart) { reset(); setPreviewRun(run => run + 1) }
      if (destination.reset) onPage(destination.pageId)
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
  }, [active, project, pageId, onPage, stateId, cameraId, history, report, scene, camera, setPreviewRun, root, reset])
  return { trail, reset, feedback, unmanaged }
}
