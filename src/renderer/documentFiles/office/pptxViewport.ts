import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'

/** Keep the SDK's document coordinates intact. Only its zoom changes, and
 * native scrolling moves the whole stage, including text and selection handles. */
export function fitPptxViewport(view: HTMLElement, stage: HTMLElement, size: { width: number; height: number }, zoom = 0) {
  const w = view.clientWidth, h = view.clientHeight
  const inset = Math.min(28, Math.round(Math.min(w, h) * .05))
  const scale = zoom || Math.min(Math.max(1, w - 2 * inset) / size.width, Math.max(1, h - 2 * inset) / size.height)
  stage.style.width = size.width * scale + 'px'
  stage.style.height = size.height * scale + 'px'
  // Leave room to pan even when the whole slide fits. Keep a visible edge.
  stage.style.margin = Math.max(0, h - 56) + 'px ' + Math.max(0, w - 56) + 'px'
  return scale
}

export function centerPptxViewport(view: HTMLElement) {
  view.scrollLeft = (view.scrollWidth - view.clientWidth) / 2
  view.scrollTop = (view.scrollHeight - view.clientHeight) / 2
}

export function usePptxPan(viewport: RefObject<HTMLDivElement | null>, active: boolean) {
  const [hand, setHand] = useState(false)
  const [space, setSpace] = useState(false)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  useEffect(() => {
    if (!active) return
    const down = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return
      const target = event.target
      if (!(target instanceof Element) || (target !== document.body && !viewport.current?.contains(target))) return
      if (target.closest('input, textarea, select, button, [contenteditable], [role="textbox"]')) return
      event.preventDefault()
      event.stopPropagation()
      setSpace(true)
    }
    const up = (event: KeyboardEvent) => { if (event.code === 'Space') setSpace(false) }
    const reset = () => {
      setSpace(false)
      drag.current = null
      viewport.current?.removeAttribute('data-panning')
    }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', reset)
      reset()
    }
  }, [active, viewport])
  function start(event: PointerEvent<HTMLDivElement>) {
    const view = event.currentTarget
    // Blank space inside the slide belongs to the editor's marquee selection.
    if (!active || drag.current || !event.isPrimary || (event.button !== 1
      && (event.button !== 0 || (!space && !hand && event.target !== view)))) return false
    event.preventDefault()
    event.stopPropagation()
    view.setPointerCapture(event.pointerId)
    view.setAttribute('data-panning', '')
    drag.current = { id: event.pointerId, x: view.scrollLeft + event.clientX, y: view.scrollTop + event.clientY }
    return true
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (start?.id !== event.pointerId) return
    event.currentTarget.scrollLeft = start.x - event.clientX
    event.currentTarget.scrollTop = start.y - event.clientY
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    event.currentTarget.removeAttribute('data-panning')
  }
  return { hand, setHand, events: {
    'data-hand': active && (hand || space) || undefined,
    onPointerDownCapture: start, onPointerMove: move, onLostPointerCapture: end,
  } }
}
