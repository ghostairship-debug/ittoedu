import { useRef, type PointerEvent } from 'react'

/** Only the unscaled scrollport moves. The browser still owns text drags,
 * native touch scrolling and the editor's image and table handles. */
export function useWordPagePan() {
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  return {
    onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
      const viewport = event.currentTarget
      if (event.pointerType === 'touch' || drag.current || !(event.target instanceof Element)) return
      if (event.button !== 1 && (event.button !== 0 || event.target.closest('.office-word-pagination-host,.office-word-story,button,input'))) return
      if (viewport.scrollHeight <= viewport.clientHeight && viewport.scrollWidth <= viewport.clientWidth) return
      event.preventDefault()
      event.stopPropagation()
      if (viewport.tabIndex >= 0) viewport.focus({ preventScroll: true })
      viewport.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, x: event.clientX + viewport.scrollLeft, y: event.clientY + viewport.scrollTop }
      viewport.dataset.panning = 'true'
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const start = drag.current
      if (!start || event.pointerId !== start.id) return
      event.currentTarget.scrollLeft = start.x - event.clientX
      event.currentTarget.scrollTop = start.y - event.clientY
    },
    onLostPointerCapture(event: PointerEvent<HTMLDivElement>) {
      if (drag.current?.id !== event.pointerId) return
      drag.current = null
      delete event.currentTarget.dataset.panning
    },
  }
}
