import { useEffectEvent, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Focus, Minus, Plus } from 'lucide-react'

const centered = { x: 0, y: 0, zoom: 1 }
type Pan = { id: number; startX: number; startY: number; initial: typeof centered; moved: boolean; canTap: boolean }

// The viewport owns only the display transform. All layer and video coordinates
// stay in document pixels, including while the workspace changes size.
export function useStudioViewport(key: string | undefined, width: number, height: number, options?: {
  editing(): boolean
  onTap(): void
}) {
  const area = useRef<HTMLDivElement>(null)
  const mouseButton = useRef<HTMLButtonElement | null>(null)
  const pan = useRef<Pan | undefined>(undefined)
  const [bounds, setBounds] = useState({ width: 0, height: 0 })
  const [view, setView] = useState(centered)
  const [space, setSpace] = useState(false)
  const gutter = bounds.width < 830 ? 16 : 28
  const fit = Math.min(Math.max(1, bounds.width - 2 * gutter) / width, Math.max(1, bounds.height - 2 * gutter) / height)
  const scale = fit * view.zoom
  const reset = () => setView(centered)
  function zoom(factor: number, x = 0, y = 0) {
    if (pan.current || options?.editing()) return
    setView(previous => {
      const next = Math.max(.2, Math.min(8, previous.zoom * factor))
      const ratio = next / previous.zoom
      return { zoom: next, x: x + (previous.x - x) * ratio, y: y + (previous.y - y) * ratio }
    })
  }
  const wheel = useEffectEvent((e: WheelEvent) => {
    if (e.target instanceof Element && e.target.closest('[role="toolbar"], [popover]')) return
    e.preventDefault()
    const rect = area.current!.getBoundingClientRect()
    zoom(Math.exp(-e.deltaY * .0014), (e.clientX - rect.left - rect.width / 2) / fit, (e.clientY - rect.top - rect.height / 2) / fit)
  })
  const keyDown = useEffectEvent((e: KeyboardEvent) => {
    const node = area.current
    if (!node || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || pan.current || options?.editing()) return
    if (e.key !== '0' && e.code !== 'Space') return
    const target = e.target
    if (!(target instanceof Element) || target.closest('[popover], input, select, textarea, [contenteditable]')) return
    const editorControl = target instanceof HTMLButtonElement && node.closest('section')?.contains(target)
    if (editorControl || !node.contains(target)) {
      if (editorControl && e.code === 'Space' && target !== mouseButton.current) return
      if (!node.matches(':hover') || target.closest('[role="toolbar"]:hover')) return
      if (!editorControl && target !== document.body && target !== node.closest('.studio')) return
    }
    if (e.key === '0') reset()
    else if (e.code === 'Space' && options) { e.preventDefault(); setSpace(true) }
  })
  useLayoutEffect(() => {
    const node = area.current
    if (!node || !key) return
    setView(centered)
    const measure = () => setBounds({ width: node.clientWidth, height: node.clientHeight })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(node)
    measure()
    const release = () => setSpace(false)
    const keyUp = (e: KeyboardEvent) => { if (e.code === 'Space') release() }
    const editor = node.closest('section')
    // Chrome changes :focus-visible on Space itself, so check when the button receives focus.
    const trackFocus = ({ target }: FocusEvent) => {
      mouseButton.current = target instanceof HTMLButtonElement && !target.matches(':focus-visible') ? target : null
    }
    editor?.addEventListener('focusin', trackFocus)
    node.addEventListener('wheel', wheel, { passive: false })
    // WorkflowStudio stops bubbling keystrokes before they reach the window.
    window.addEventListener('keydown', keyDown, true)
    window.addEventListener('keyup', keyUp, true)
    window.addEventListener('blur', release)
    return () => {
      pan.current = undefined
      observer?.disconnect()
      editor?.removeEventListener('focusin', trackFocus)
      node.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', keyDown, true)
      window.removeEventListener('keyup', keyUp, true)
      window.removeEventListener('blur', release)
    }
  }, [key, width, height])

  function begin(e: PointerEvent<HTMLDivElement>) {
    if (e.button > 1 || !e.isPrimary || pan.current || options?.editing()) return
    e.preventDefault()
    e.currentTarget.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    pan.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, initial: view, moved: false, canTap: !space && e.button === 0 }
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const drag = pan.current
    if (!drag || drag.id !== e.pointerId) return
    const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return
    drag.moved = true
    setView({ ...drag.initial, x: drag.initial.x + dx / fit, y: drag.initial.y + dy / fit })
  }
  function finish(e: PointerEvent<HTMLDivElement>) {
    const drag = pan.current
    if (!drag || drag.id !== e.pointerId) return
    pan.current = undefined
    if (e.type !== 'pointerup') setView(drag.initial)
    else if (!drag.moved && drag.canTap) options?.onTap()
  }
  return {
    space, scale, zoom, reset,
    surface: { ref: area, tabIndex: 0, onPointerDown: begin, onPointerMove: move, onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish },
    style: {
      width: width * scale, height: height * scale,
      left: (bounds.width - width * scale) / 2 + view.x * fit,
      top: (bounds.height - height * scale) / 2 + view.y * fit,
    },
  }
}

export function StudioZoom({ view }: { view: ReturnType<typeof useStudioViewport> }) {
  return <>
    <button type="button" aria-label="缩小画布" title="缩小画布" onClick={() => view.zoom(1 / 1.25)}><Minus size={15}/></button>
    <button type="button" title="适应窗口" style={{ minWidth: 50, fontVariantNumeric: 'tabular-nums' }} onClick={view.reset}>{Math.round(view.scale * 100)}%</button>
    <button type="button" aria-label="放大画布" title="放大画布" onClick={() => view.zoom(1.25)}><Plus size={15}/></button>
    <button type="button" title="适应画布并居中（0）" aria-label="适应画布并居中" onClick={view.reset}><Focus size={15}/></button>
  </>
}
