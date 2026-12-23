import { useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { svgPathPoints } from '../../shared/html/svgPathPoints'
import type { FrameEdit, ProjectMotionTrack as GlxMotionTrack } from '../../shared/html/v2/glxMotionTypes'
import type { EditorHit } from './glxSourceEditing'

type Point = { x: number; y: number }
type Handle = Point & { percent: number; at?: number }

// The first gesture defines the destination. A straight quadratic with a
// midpoint handle can then be bent without converting between motion models.
export function GlxDrawPath({ frame, hit, disabled, finish }: {
  frame: HTMLIFrameElement; hit: EditorHit; disabled: boolean; finish(path: string): void
}) {
  const [point, move] = useState<Point>()
  const host = frame.parentElement
  if (!host) return null
  const start = { x: hit.rect.x + hit.rect.width / 2, y: hit.rect.y + hit.rect.height / 2 }
  function local(event: PointerEvent<SVGSVGElement>) {
    return new DOMPoint(event.clientX, event.clientY).matrixTransform(event.currentTarget.getScreenCTM()!.inverse())
  }
  return createPortal(<svg className="glx-time-path" aria-label="选择运动终点"
    onPointerDown={event => {
      if (disabled || event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.setPointerCapture(event.pointerId)
      move(local(event))
    }} onPointerMove={event => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) move(local(event))
    }} onPointerCancel={() => move(undefined)}
    onPointerUp={event => {
      if (disabled || !event.currentTarget.hasPointerCapture(event.pointerId)) return
      move(undefined)
      const p = local(event), dx = p.x - start.x, dy = p.y - start.y
      const [a, b, c, d] = hit.inverse
      const x = +(dx * a + dy * c).toFixed(2), y = +(dx * b + dy * d).toFixed(2)
      if (Math.hypot(x, y) > 1) finish('M0 0 Q' + [x / 2, y / 2, x, y].join(' '))
    }}>
    <circle cx={start.x} cy={start.y} r={7} data-current="true" />
    {point && <>
      <polyline points={start.x + ',' + start.y + ' ' + point.x + ',' + point.y}/>
      <circle cx={point.x} cy={point.y} r={6}/>
    </>}
  </svg>, host)
}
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
  if (track.kind === 'waapi' || !track.editableFrames || !current || !Number.isFinite(det) || !det ||
      (!track.curve && track.frames.some(f => 'offset-path' in f.values || 'offset-distance' in f.values)) ||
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
  return { handles, translate, curveMatrix: [d / det, -b / det, -c / det, a / det, center.x, center.y] }
}

// Existing authored paths can have a different offset-anchor or use another
// reference box. In that case show their own coordinate system in the panel.
export function GlxMotionCurve({ frame, matrix, d, edit, disabled }: {
  frame?: HTMLIFrameElement
  matrix?: number[]
  d: string
  edit(d: string): void
  disabled: boolean
}) {
  const drag = useRef<{ pointer: number; index: number; start: DOMPoint; inverse: DOMMatrix; original: string } | undefined>(undefined)
  const [draft, move] = useState<string>()
  const base = svgPathPoints(d), points = draft ? svgPathPoints(draft) : base
  const xs = base.map(p => p.x), ys = base.map(p => p.y)
  const x = Math.min(...xs), y = Math.min(...ys)
  const width = Math.max(1, Math.max(...xs) - x), height = Math.max(1, Math.max(...ys) - y)
  const host = matrix && frame?.parentElement
  const r = host ? 6 : Math.max(width, height) * .034
  // Keep the grab offset and projection from pointerdown. A scaled canvas
  // and a capture that ends before the next paint must both use that origin.
  function pathAt(event: PointerEvent<SVGGElement>) {
    const held = drag.current
    if (!held || held.pointer !== event.pointerId || held.original !== d) return
    const point = base[held.index]
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(held.inverse)
    if (p.x === held.start.x && p.y === held.start.y) return d
    return point.move(+(point.x + p.x - held.start.x).toFixed(2), +(point.y + p.y - held.start.y).toFixed(2))
  }
  function release() { drag.current = undefined; move(undefined) }
  const view = <svg className={host ? 'glx-time-path glx-time-curve' : 'glx-curve-panel'} aria-label="编辑运动曲线"
    viewBox={host ? undefined : [x - r * 2, y - r * 2, width + r * 4, height + r * 4].join(' ')}>
    <g transform={host ? 'matrix(' + matrix.join(' ') + ')' : undefined}
      onPointerDown={event => {
        const index = (event.target as Element).closest('[data-handle]')?.getAttribute('data-handle')
        const inverse = event.currentTarget.getScreenCTM()?.inverse()
        if (disabled || drag.current || event.button !== 0 || index == null || !inverse) return
        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { pointer: event.pointerId, index: Number(index), original: d, inverse,
          start: new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse) }
      }} onPointerCancel={release} onLostPointerCapture={release}
      onPointerMove={event => {
        if (drag.current?.pointer === event.pointerId) move(pathAt(event))
      }} onPointerUp={event => {
        if (drag.current?.pointer !== event.pointerId) return
        const next = pathAt(event)
        release()
        if (!disabled && next && next !== d) edit(next)
      }}>
      <path d={draft ?? d} />
      {points.map((p, i) => p.anchors.map((a, j) =>
        <line key={i + '-' + j} x1={a.x} y1={a.y} x2={p.x} y2={p.y} />))}
      {points.map((p, i) => <g key={i} data-handle={i}>
        {host && <circle className="glx-curve-hit" cx={p.x} cy={p.y} r={r} />}
        <circle cx={p.x} cy={p.y} data-point={i} data-current={p.kind === 'control'} r={r}>
          <title>{p.kind === 'control' ? '曲线控制点' : '路径节点'} · {p.x}，{p.y}</title>
        </circle>
      </g>)}
    </g>
  </svg>
  return host ? createPortal(view, host) : view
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
