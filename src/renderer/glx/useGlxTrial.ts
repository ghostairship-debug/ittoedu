import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import { canClickPlacement, cancelPlacementClicks, listenPlacementGestures, runPlacementClick } from '../../shared/workbench/glxPlacementAction'
import { createGlxHistory, type resolveGlxNavigation } from './glxNavigation'

type Hop = {
  from: string; to: string; input?: string; label?: string; cameraId?: string; issue?: string
  blockId?: string; outlet?: string; placement?: boolean; selector?: string; trigger?: string
}
type Props = {
  root: RefObject<HTMLElement | null>; active: boolean; revision?: number; project?: ProjectData
  pageId?: string; stateId?: string; cameraId?: string; onPage(id: string): void
  scene(id?: string): void; camera(id?: string): void; report(issue: string): void
  setPreviewRun(run: (value: number) => number): void
}

/** Author navigation never pushes history. Pausing a run keeps its actual return path. */
export function useGlxTrial({ root, active, revision, project, pageId, stateId, cameraId,
  onPage, camera, scene, report, setPreviewRun }: Props) {
  const [feedback, setFeedback] = useState('')
  const [trail, setTrail] = useState<Hop[]>([])
  const history = useMemo(() => createGlxHistory(), [project?.manifest.projectId])
  const reset = useCallback(() => {
    history.clear()
    setFeedback('')
    setTrail(previous => previous.length ? [] : previous)
  }, [history])
  useEffect(() => {
    // A patch invalidates reachability evidence, but does not erase a paused visitor's path.
    setTrail(previous => previous.length ? [] : previous)
  }, [revision, history])
  useEffect(() => {
    const owner = root.current
    if (!active || !project || !pageId || !owner) return
    const navigate = (event: MessageEvent) => {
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
      const input = ['mouse','pen','touch','keyboard'].includes(value.input) ? value.input as string : undefined
      const outlet = typeof value.outlet === 'string' ? value.outlet : undefined
      const deliver = (command: Parameters<typeof resolveGlxNavigation>[3]) => {
        let issue: string | undefined
        const destination = history.resolve(project, pageId, stateId, cameraId, command, block,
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
      if (value.placement === true) {
        const placed = blocksForPage(project, pageId).find(b => b.id === block)
        if (holder && placed?.onClick && !placed.onClick.disabled && canClickPlacement(placed.path))
          runPlacementClick(holder, placed.onClick, deliver)
      } else deliver(value)
    }
    window.addEventListener('message', navigate)
    const stop = listenPlacementGestures(owner, blocksForPage(project, pageId), navigate)
    return () => {
      stop()
      window.removeEventListener('message', navigate)
      cancelPlacementClicks(owner)
    }
  }, [active, project, pageId, onPage, stateId, cameraId, history, report, scene, camera, setPreviewRun, root, reset])
  return { trail, reset, feedback }
}
