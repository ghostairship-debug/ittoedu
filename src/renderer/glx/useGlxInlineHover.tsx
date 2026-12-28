import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { OpenPoint } from './GlxSurface'
import { blankHit, canWriteFrame, inlinePlacement, requestInlineHit, scrollOriginal } from './glxInlineTarget'
import { programInterior } from './glxProgramPoint'

export function useGlxInlineHover(active: boolean, project?: ProjectData, revision?: number) {
  const [hover, setHover] = useState<ReturnType<typeof createPortal>>()
  const hoverTask = useRef<AbortController | null>(null)
  const leave = useCallback(() => {
    hoverTask.current?.abort()
    setHover(undefined)
  }, [])
  useLayoutEffect(() => { leave(); return () => hoverTask.current?.abort() }, [active, revision, leave])

  function onOriginalHover(event: PointerEvent<HTMLDivElement>, path: string, point: OpenPoint) {
    const source = project?.files[path]
    if (!active || event.buttons || revision === undefined || typeof source !== 'string') return leave()
    const p = inlinePlacement(event.currentTarget, point.blockId, event, path, source, revision)
    if (!p || !canWriteFrame(p.frame)) return leave()
    hoverTask.current?.abort()
    const task = new AbortController()
    hoverTask.current = task
    const timer = window.setTimeout(() => {
      void requestInlineHit(p, task.signal, undefined, true).then(hit => {
        if (task.signal.aborted) return
        if (!hit || blankHit(p.frame, hit)) return setHover(undefined)
        // The drag box may be a full-width paragraph or a button surrounding
        // several labels. Highlight the exact text run only over its ink.
        const { inline } = hit, x = p.x * p.frame.clientWidth, y = p.y * p.frame.clientHeight
        const shape = hit.canvasRow
        if (shape && programInterior(hit, x, y, p.sx, p.sy)) {
          setHover(createPortal(<div aria-hidden className="glx-inline-outline glx-inline-hover" style={{
            left:p.left, top:p.top, width:shape.w, height:shape.h, transformOrigin:'0 0',
            transform:'matrix(' + shape.matrix.join(',') + ')',
          }} />, p.host))
          return
        }
        const rect = inline && x >= inline.x && y >= inline.y &&
          x < inline.x + inline.width && y < inline.y + inline.height ? inline : hit.rect
        setHover(createPortal(<div aria-hidden className="glx-inline-outline glx-inline-hover"
          data-overlap={!!hit.coverage} style={{ left: p.left + rect.x, top: p.top + rect.y,
            width: rect.width, height: rect.height }} />, p.host))
      }).catch(() => { if (!task.signal.aborted) setHover(undefined) })
    }, 45)
    task.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  }

  function onOriginalWheel(event: WheelEvent, path: string, point: OpenPoint, fallback?: () => void) {
    const viewport = event.target instanceof Element && event.target.closest<HTMLElement>('.glx-surface-viewport')
    const source = project?.files[path]
    if (!active || !viewport || event.ctrlKey || revision === undefined || typeof source !== 'string') return false
    const p = inlinePlacement(viewport, point.blockId, event, path, source, revision)
    if (!p || !canWriteFrame(p.frame)) return false
    leave()
    scrollOriginal(p, event, fallback)
    return true
  }
  return { hover, onOriginalHover, onOriginalWheel, onOriginalLeave: leave }
}
