import { useRef, type PointerEvent } from 'react'

export type ContentDockEdge = 'left' | 'right' | 'top' | 'bottom'

/** left/top grow when the pointer moves toward positive axes; right/bottom invert. */
export function contentDockResizeSign(dock: ContentDockEdge): 1 | -1 {
  return dock === 'right' || dock === 'bottom' ? -1 : 1
}

interface SplitterProps {
  label: string
  orientation: 'vertical' | 'horizontal'
  value: number
  min: number
  max: number
  direction?: 1 | -1
  onResizeDelta(deltaPx: number): void
  onResizeStart?(): void
  onResizeEnd?(): void
  className?: string
}

export function WorkbenchSplitter({ label, orientation, value, min, max, direction = 1,
  onResizeDelta, onResizeStart, onResizeEnd, className }: SplitterProps) {
  const drag = useRef<{ id: number; origin: number; initial: number } | null>(null)
  const vertical = orientation === 'vertical'
  const position = (event: PointerEvent) => vertical ? event.clientX : event.clientY
  const resize = (requested: number) => {
    const next = Math.min(max, Math.max(min, requested))
    // A constrained pane may be smaller than the user's saved desktop width.
    if (next !== value) onResizeDelta(next - value)
  }
  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    event.currentTarget.classList.remove('is-dragging')
    onResizeEnd?.()
  }
  return <div
    role="separator"
    tabIndex={0}
    aria-label={label}
    aria-orientation={orientation}
    aria-valuemin={Math.round(min)}
    aria-valuemax={Math.round(max)}
    aria-valuenow={Math.round(value)}
    aria-valuetext={Math.round(value) + ' 像素'}
    className={`workbench-splitter workbench-splitter--${orientation}${className ? ' ' + className : ''}`}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, origin: position(event), initial: value }
      event.currentTarget.classList.add('is-dragging')
      onResizeStart?.()
    }}
    onPointerMove={event => {
      const start = drag.current
      if (start?.id === event.pointerId) resize(start.initial + (position(event) - start.origin) * direction)
    }}
    onPointerUp={endDrag}
    onPointerCancel={endDrag}
    onLostPointerCapture={endDrag}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      const delta = event.key === (vertical ? 'ArrowLeft' : 'ArrowUp') ? -16
        : event.key === (vertical ? 'ArrowRight' : 'ArrowDown') ? 16 : 0
      if (!delta) return
      event.preventDefault()
      event.stopPropagation()
      resize(value + delta * direction)
    }}
  />
}
