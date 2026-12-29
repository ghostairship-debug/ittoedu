import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { uncut } from '../../shared/workbench/glxImageDisplay'
import '../editing/crop/imageCrop.css'

type CropEdges = typeof uncut

interface Props {
  anchor: DOMRect
  frame?: { w: number; h: number }
  rotation?: number
  crop: CropEdges
  onApply(crop: CropEdges): void
  onCancel(): void
  /** Omit when the page already shows the whole image behind this overlay. */
  renderWhole?(width: number, height: number): ReactNode
  renderPreview?(crop: CropEdges, w: number, h: number, zoom: number): ReactNode
  guides?: ReactNode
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

// A corner keeps the opposite corner fixed. A single edge expands around the
// other axis's centre, shifting it back into the image at a boundary.
function proportional(start: CropEdges, handle: CropHandle, next: CropEdges): CropEdges {
  const w = 1 - start.left - start.right, h = 1 - start.top - start.bottom
  const west = handle.includes('w'), east = handle.includes('e')
  const north = handle.includes('n'), south = handle.includes('s')
  const sx = (1 - next.left - next.right) / w, sy = (1 - next.top - next.bottom) / h
  const scale = Math.min((1 - (west ? start.right : east ? start.left : 0)) / w,
    (1 - (north ? start.bottom : south ? start.top : 0)) / h,
    Math.max(.01 / w, .01 / h, Math.abs(sx - 1) > Math.abs(sy - 1) ? sx : sy))
  const dx = Math.max(0, 1 - w * scale), dy = Math.max(0, 1 - h * scale)
  const left = west ? dx - start.right : east ? start.left : Math.max(0, Math.min(dx, start.left + w * (1 - scale) / 2))
  const top = north ? dy - start.bottom : south ? start.top : Math.max(0, Math.min(dy, start.top + h * (1 - scale) / 2))
  return { left: Math.max(0, left), top: Math.max(0, top), right: Math.max(0, dx - left), bottom: Math.max(0, dy - top) }
}

export function GlxImageCrop({ anchor, frame, rotation = 0, crop, onApply, onCancel, renderWhole, renderPreview, guides }: Props) {
  const dialog = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState(crop)
  const [locked, setLocked] = useState(false)
  const [preview, setPreview] = useState(false)
  const adjust = (start: CropEdges, handle: CropHandle, next: CropEdges) =>
    setDraft(locked ? proportional(start, handle, next) : next)
  const drag = useRef<{ id: number; x: number; y: number; start: CropEdges; handle: CropHandle } | null>(null)

  // Reconstruct the source from the applied crop. Moving the handles never moves the source.
  const cos = Math.cos(rotation * Math.PI / 180), sin = Math.sin(rotation * Math.PI / 180)
  const zoom = frame ? anchor.width / (Math.abs(cos) * frame.w + Math.abs(sin) * frame.h) : 1
  const w = frame ? frame.w * zoom : anchor.width, h = frame ? frame.h * zoom : anchor.height
  const cx = anchor.left + anchor.width / 2, cy = anchor.top + anchor.height / 2
  const applied = renderWhole ? crop : uncut
  const width = w / (1 - applied.left - applied.right), height = h / (1 - applied.top - applied.bottom)
  const whole = { width, height, left: cx - w / 2 - width * applied.left, top: cy - h / 2 - height * applied.top }
  const orientation = (rect: { left: number; top: number }) => ({
    transformOrigin: `${cx - rect.left}px ${cy - rect.top}px`, transform: 'rotate(' + rotation + 'deg)',
  })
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
    const x = event.clientX - current.x, y = event.clientY - current.y
    const dx = (x * cos + y * sin) / width, dy = (y * cos - x * sin) / height
    if (dx || dy) dialog.current?.focus({ preventScroll: true })
    adjust(current.start, current.handle, move(current.start, current.handle, dx, dy))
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
      const controls = event.currentTarget.querySelectorAll<HTMLElement>('button, input, [role="slider"]')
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
        adjust(draft, handle, { ...draft, [edge]: event.key === 'Home' ? 0 : maxCrop(draft[opposite]) })
      } else if (dx || dy) {
        event.preventDefault()
        adjust(draft, handle, move(draft, handle, dx / width, dy / height))
      }
    }
  }

  return createPortal(<div ref={dialog} className="image-crop" data-page-image={!renderWhole || undefined} role="dialog" aria-label="裁剪图片" aria-modal="true"
    tabIndex={-1} onKeyDown={keyboard} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <div className="image-crop__backdrop" data-testid="image-crop-backdrop"
      onPointerDown={event => {
        event.preventDefault()
        const dx = event.clientX - cx, dy = event.clientY - cy
        const x = cx + dx * cos + dy * sin - whole.left, y = cy + dy * cos - dx * sin - whole.top
        if (!drag.current && event.button === 0 && (x < 0 || x > width || y < 0 || y > height)) onCancel()
      }} />
    {/* A single masked source preserves transparency and keeps animated frames in sync. */}
    {preview && renderPreview ? <div className="image-crop__clip" inert style={{ ...box, ...orientation(box) }}>
      {renderPreview(draft, box.width / zoom, box.height / zoom, zoom)}
    </div> : renderWhole && <div className="image-crop__whole" inert style={{
      ...whole, ...orientation(whole), opacity: 1, maskRepeat: 'no-repeat',
      maskImage: 'linear-gradient(#fff, #fff), linear-gradient(#ffffff61, #ffffff61)',
      maskSize: `${box.width}px ${box.height}px, 100% 100%`,
      maskPosition: `${box.left - whole.left}px ${box.top - whole.top}px, 0 0`,
    }}>{renderWhole(width, height)}</div>}
    <div className="image-crop__bar" onPointerDown={event => {
      if (event.target === event.currentTarget) event.preventDefault()
    }} style={{
      left: `clamp(8px, calc(${cx}px - var(--crop-bar-width) / 2), 100% - var(--crop-bar-width) - 8px)`,
      top: `clamp(8px, ${anchor.top >= 98 ? anchor.top - 92 : anchor.bottom + 14}px, 100% - 86px)`,
    }}>
      <button type="button" onClick={() => onApply(draft)}>完成</button>
      <button type="button" onClick={() => setDraft(uncut)}>显示整张图</button>
      <button type="button" onClick={() => onCancel()}>取消</button>
      <button type="button" aria-pressed={locked} onClick={() => setLocked(!locked)}>锁定比例</button>
      {renderPreview && <button type="button" aria-pressed={preview} onClick={() => setPreview(!preview)}>预览</button>}
      <div className="glx-image-edges">
        {Object.entries(edges).map(([handle, [label, edge, opposite]]) =>
          <label key={edge}>{label}<input aria-label={`裁剪${label}边百分比`} type="number" min="0" max={maxCrop(draft[opposite]) * 100}
            step=".1" value={Number((draft[edge] * 100).toFixed(2))}
            onChange={event => {
              const value = event.target.valueAsNumber
              if (Number.isFinite(value)) adjust(draft, handle as CropHandle,
                { ...draft, [edge]: Math.min(maxCrop(draft[opposite]), Math.max(0, value / 100)) })
            }} />%</label>)}
      </div>
    </div>
    <div className="image-crop__frame" data-testid="image-crop-box" style={{ ...box, ...orientation(box) }}>
      {!preview && guides}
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
