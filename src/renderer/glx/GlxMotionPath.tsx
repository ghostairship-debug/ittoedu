import { useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { FrameEdit, GlxMotionTrack } from '../../shared/html/v2/glxMotionTypes'
import type { EditorHit } from './glxSourceEditing'

type Point = { x: number; y: number }
type Handle = Point & { percent: number; at?: number }
function pixels(value?: string) {
  if (!value || value === 'none') return { x: 0, y: 0 }
  const parts = value.trim().split(/\s+/)
  if (parts.length > 2 || !parts.every(p => /^(?:0|-?(?:\d+\.?\d*|\.\d+)px)$/.test(p))) return
  return { x: parseFloat(parts[0]), y: parseFloat(parts[1] ?? '0') }
}

// Translate belongs to the object's parent coordinates. Account for nested
// transforms inside the page as well as the surface's own zoom and rotation.
export function motionGeometry(hit: EditorHit, track: GlxMotionTrack) {
  const current = pixels(hit.translate)
  const [a, b, c, d] = hit.inverse, det = a * d - b * c
  if (!track.editableFrames || !current || !Number.isFinite(det) || !det ||
      track.path.length !== hit.box.length || !track.path.every((p, i) => p.index === hit.box[i].index && p.name === hit.box[i].name)) return
  const { x, y, width, height } = hit.rect
  const center = { x: x + width / 2, y: y + height / 2 }
  const map = (p: Point) => ({
    x: center.x + (d * (p.x - current.x) - c * (p.y - current.y)) / det,
    y: center.y + (a * (p.y - current.y) - b * (p.x - current.x)) / det,
  })
  const handles: Handle[] = []
  const stops = new Set([0, ...track.frames.map(row => row.percent), 100])
  for (const percent of [...stops].sort((l, r) => l - r)) {
    const row = track.frames.find(row => row.percent === percent)
    if (!row?.values.translate && percent !== 0 && percent !== 100) continue
    const position = row?.values.translate ? pixels(row.values.translate) : current
    if (!position) return
    handles.push({ ...map(position), percent, at: row?.percent })
  }
  function translate(p: Point) {
    const dx = p.x - center.x, dy = p.y - center.y
    const px = (n: number) => +n.toFixed(2) + 'px'
    return px(current!.x + a * dx + c * dy) + ' ' + px(current!.y + b * dx + d * dy)
  }
  return { handles, translate }
}

export function GlxMotionPath({ frame, geometry, percent, edit, disabled }: {
  frame: HTMLIFrameElement
  geometry: NonNullable<ReturnType<typeof motionGeometry>>
  percent: number
  disabled: boolean
  edit(change: FrameEdit): void
}) {
  const [drag, move] = useState<Handle>()
  const host = frame.parentElement
  if (!host) return null
  function location(event: PointerEvent<SVGSVGElement>) {
    const screen = event.currentTarget.getScreenCTM()!
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(screen.inverse())
    return { x: p.x, y: p.y }
  }
  const handles = geometry.handles.map(item => item.percent === drag?.percent ? drag : item)
  if (drag && !handles.includes(drag)) handles.push(drag)
  handles.sort((l, r) => l.percent - r.percent)
  return createPortal(<svg className="glx-time-path" aria-label="在画布上调整运动路径"
    onPointerDown={event => {
      if (disabled || event.button !== 0) return
      event.stopPropagation()
      event.preventDefault()
      const id = (event.target as Element).getAttribute('data-percent')
      const point = geometry.handles.find(h => h.percent === (id === null ? percent : Number(id)))
      event.currentTarget.setPointerCapture(event.pointerId)
      move({ ...point, percent: point?.percent ?? percent, ...location(event) })
    }}
    onPointerMove={event => {
      if (drag && event.currentTarget.hasPointerCapture(event.pointerId)) move({ ...drag, ...location(event) })
    }}
    onPointerCancel={() => move(undefined)}
    onPointerUp={event => {
      if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return
      move(undefined)
      if (!disabled) edit({ at: drag.at, percent: drag.percent, values: { translate: geometry.translate(location(event)) } })
    }}>
    <polyline points={handles.map(p => p.x + ',' + p.y).join(' ')} />
    {[...handles].sort((a, b) => Number(a.percent === percent) - Number(b.percent === percent))
      .map(p => <circle key={p.percent} cx={p.x} cy={p.y} r={p.percent === percent ? 8 : 6}
      data-percent={p.percent} data-current={p.percent === percent}><title>{p.percent}%</title></circle>)}
  </svg>, host)
}
