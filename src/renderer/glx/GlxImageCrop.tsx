import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { uncut } from '../../shared/workbench/glxImageDisplay'
import '../editing/crop/imageCrop.css'

type CropEdges = typeof uncut

interface Props {
  anchor: DOMRect
  crop: CropEdges
  onApply(crop: CropEdges): void
  onCancel(): void
  renderWhole(width: number, height: number): ReactNode
}

const handles = ['nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w'] as const
type CropHandle = typeof handles[number]
const edges = {
  n: ['上', 'top', 'bottom'], e: ['右', 'right', 'left'],
  s: ['下', 'bottom', 'top'], w: ['左', 'left', 'right'],
} as const

const maxCrop = (opposite: number) => Math.max(0, .99 - opposite)

function move(start: CropEdges, handle: CropHandle, dx: number, dy: number): CropEdges {
  const next = { ...start }
  const limit = (amount: number, opposite: number) => Math.max(0, Math.min(amount, maxCrop(opposite)))
  if (handle.includes('w')) next.left = limit(start.left + dx, start.right)
  if (handle.includes('e')) next.right = limit(start.right - dx, start.left)
  if (handle.includes('n')) next.top = limit(start.top + dy, start.bottom)
  if (handle.includes('s')) next.bottom = limit(start.bottom - dy, start.top)
  return next
}

export function GlxImageCrop({ anchor, crop, onApply, onCancel, renderWhole }: Props) {
  const dialog = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState(crop)
  const drag = useRef<{ id: number; x: number; y: number; start: CropEdges; handle: CropHandle } | null>(null)

  // Reconstruct the source from the applied crop. Moving the handles never moves the source.
  const width = anchor.width / (1 - crop.left - crop.right)
  const height = anchor.height / (1 - crop.top - crop.bottom)
  const whole = { width, height, left: anchor.left - width * crop.left, top: anchor.top - height * crop.top }
  const box = {
    left: whole.left + width * draft.left, top: whole.top + height * draft.top,
    width: width * (1 - draft.left - draft.right), height: height * (1 - draft.top - draft.bottom),
  }

  useLayoutEffect(() => {
    const previous = document.activeElement
    dialog.current?.focus({ preventScroll: true })
    return () => { if (previous instanceof HTMLElement) previous.focus({ preventScroll: true }) }
  }, [])

  function begin(event: PointerEvent, handle: CropHandle) {
    event.preventDefault()
    if (drag.current || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, start: draft, x: event.clientX, y: event.clientY, handle }
  }

  function update(event: PointerEvent) {
    const current = drag.current
    if (!current || current.id !== event.pointerId) return
    const dx = (event.clientX - current.x) / width, dy = (event.clientY - current.y) / height
    if (dx || dy) dialog.current?.focus({ preventScroll: true })
    setDraft(move(current.start, current.handle, dx, dy))
    if (event.type === 'pointerup') drag.current = null
  }

  function stop(event: PointerEvent) {
    if (drag.current?.id === event.pointerId) drag.current = null
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation()
    if (event.nativeEvent.isComposing) return
    const target = event.target as HTMLElement
    if (event.key === 'Escape') {
      event.preventDefault()
      onCancel()
    } else if (event.key === 'Enter' && !target.matches('button')) {
      event.preventDefault()
      onApply(draft)
    } else if (event.key === 'Tab') {
      const controls = event.currentTarget.querySelectorAll<HTMLElement>('button, [role="slider"]')
      const first = controls[0], last = controls[controls.length - 1]
      if (target === dialog.current || target === (event.shiftKey ? first : last)) {
        event.preventDefault()
        const next = event.shiftKey ? last : first
        next.focus()
      }
    } else if (target.dataset.handle && target.dataset.handle in edges && !drag.current) {
      const handle = target.dataset.handle as keyof typeof edges
      const step = event.shiftKey ? 10 : 1
      const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
      const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        const [, edge, opposite] = edges[handle]
        setDraft({ ...draft, [edge]: event.key === 'Home' ? 0 : maxCrop(draft[opposite]) })
      } else if (dx || dy) {
        event.preventDefault()
        setDraft(move(draft, handle, dx / width, dy / height))
      }
    }
  }

  return createPortal(<div ref={dialog} className="image-crop" role="dialog" aria-label="裁剪图片" aria-modal="true"
    tabIndex={-1} onKeyDown={keyboard} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <div className="image-crop__backdrop" data-testid="image-crop-backdrop"
      onPointerDown={event => {
        event.preventDefault()
        const x = event.clientX - whole.left, y = event.clientY - whole.top
        if (!drag.current && event.button === 0 && (x < 0 || x > width || y < 0 || y > height)) onCancel()
      }} />
    {/* A single masked source preserves transparency and keeps animated frames in sync. */}
    <div className="image-crop__whole" inert style={{
      ...whole, opacity: 1, maskRepeat: 'no-repeat',
      maskImage: 'linear-gradient(#fff, #fff), linear-gradient(#ffffff61, #ffffff61)',
      maskSize: `${box.width}px ${box.height}px, 100% 100%`,
      maskPosition: `${box.left - whole.left}px ${box.top - whole.top}px, 0 0`,
    }}>{renderWhole(width, height)}</div>
    <div className="image-crop__bar" onPointerDown={event => {
      if (event.target === event.currentTarget) event.preventDefault()
    }} style={{
      left: `clamp(8px, calc(${box.left + box.width / 2}px - var(--crop-bar-width) / 2), 100% - var(--crop-bar-width) - 8px)`,
      top: `clamp(8px, ${box.top >= 56 ? box.top - 50 : box.top + box.height + 14}px, 100% - 44px)`,
    }}>
      <button type="button" onClick={() => onApply(draft)}>完成</button>
      <button type="button" onClick={() => setDraft(uncut)}>显示整张图</button>
      <button type="button" onClick={() => onCancel()}>取消</button>
    </div>
    <div className="image-crop__frame" data-testid="image-crop-box" style={box}>
      {handles.map(handle => {
        const edge = handle.length === 1 ? edges[handle as keyof typeof edges] : null
        return <div key={handle} data-handle={handle} className={`image-crop__handle image-crop__handle--${handle}`}
          style={{ width: 12, height: 12, transform: 'translate(-50%, -50%)' }}
          {...(edge ? {
            role: 'slider', tabIndex: 0, 'aria-label': `裁剪${edge[0]}边`,
            'aria-orientation': handle === 'n' || handle === 's' ? 'vertical' as const : 'horizontal' as const,
            'aria-valuemin': 0, 'aria-valuemax': maxCrop(draft[edge[2]]) * 100,
            'aria-valuenow': draft[edge[1]] * 100, 'aria-valuetext': `${(draft[edge[1]] * 100).toFixed(1)}%`,
          } : { 'aria-hidden': true })}
          onPointerDown={event => begin(event, handle)} onPointerMove={update} onPointerUp={update}
          onPointerCancel={stop} onLostPointerCapture={stop} />
      })}
    </div>
  </div>, document.body)
}
