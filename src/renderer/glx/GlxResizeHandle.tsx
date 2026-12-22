import { useRef, useState, type PointerEvent } from 'react'
import type { HtmlSourceStructure } from '../../shared/html/htmlSourceStructure'
import type { EditorHit } from './glxSourceEditing'
import { resizeHit } from './glxResizeHit'
import './GlxResizeHandle.css'

interface Props {
  hit: EditorHit
  source: string
  tree: HtmlSourceStructure
  scale: number
  onCommit(next: string): void
  onError(message: string): void
}

export function GlxResizeHandle({ hit, tree, source, scale, onCommit, onError }: Props) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null)
  const [ratio, setRatio] = useState(1)
  const { rect, resize } = hit
  if (!resize || !rect.width || !rect.height || ['body', 'html'].includes(hit.box.at(-1)!.name)) return null
  const pivot = 'issue' in resize ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : resize
  // Use the far corner when the author puts the origin on the usual handle.
  const west = pivot.x > rect.x + rect.width * .75, north = pivot.y > rect.y + rect.height * .75
  const dx = (rect.x + (west ? 0 : rect.width) - pivot.x) * scale
  const dy = (rect.y + (north ? 0 : rect.height) - pivot.y) * scale
  const factor = (event: PointerEvent) => {
    const point = start.current!
    const x = event.clientX - point.x, y = event.clientY - point.y
    return Math.hypot(x, y) < 3 ? 1 : Math.max(.01, 1 + (x * dx + y * dy) / (dx * dx + dy * dy))
  }
  const finish = () => { start.current = null; setRatio(1) }
  const apply = (value: number) => {
    try {
      const next = resizeHit(source, tree, hit, value)
      if (next !== source) onCommit(next)
    } catch (error) { onError(error instanceof Error ? error.message : '无法缩放所选对象。') }
  }
  return <>
    {ratio !== 1 && <div className="glx-resize-guide" style={{
      left: (pivot.x + (rect.x - pivot.x) * ratio) * scale, top: (pivot.y + (rect.y - pivot.y) * ratio) * scale,
      width: rect.width * ratio * scale, height: rect.height * ratio * scale }}>
      <span>{Math.round(ratio * 100)}%</span>
    </div>}
    <button type="button" className="glx-resize-handle" aria-label="等比缩放所选元素"
      title="拖动等比缩放，方向键微调"
      style={{ left: 'clamp(8px,' + (pivot.x * scale + dx * ratio) + 'px,100% - 8px)',
        top: 'clamp(8px,' + (pivot.y * scale + dy * ratio) + 'px,100% - 8px)',
        cursor: west === north ? 'nwse-resize' : 'nesw-resize' }}
      onPointerDown={event => {
        event.stopPropagation()
        if (event.button !== 0 || !event.isPrimary) return
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
      }}
      onPointerMove={event => {
        if (start.current?.id === event.pointerId) setRatio(factor(event))
      }}
      onPointerCancel={finish} onLostPointerCapture={finish}
      onPointerUp={event => {
        event.stopPropagation()
        if (start.current?.id !== event.pointerId) return
        const value = factor(event)
        finish()
        if (value !== 1) apply(value)
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') { finish(); return }
        if (!event.key.startsWith('Arrow')) return
        event.preventDefault()
        event.stopPropagation()
        apply(event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1.05 : 1 / 1.05)
      }}
      onClick={event => { if (!event.detail) apply(1.05) }} />
  </>
}
