import { useMemo, useRef, useState, type PointerEvent } from 'react'
import { invertMatrix, multiplyMatrices, transformPoint, type AffineMatrix } from '../../../core/components/geometry'
import { svgPathPoints } from '../../../shared/html/svgPathPoints'
import { svgPathSource } from '../../../shared/html/svgPathSource'
import type { ComponentAuthorSpot } from '../../../shared/contracts/component-platform/runtime'
import { commitProgramPath } from '../../course/programSvgPath'
import type { CapturedCourseTarget } from '../../documents/CourseV10DocumentBridge'

type Drag = { id: number; change(event: PointerEvent): string; commit(value: string): Promise<void> }
export function SvgPathHandles({ spot, html, matrix, clipPath, start, report }: {
  spot: ComponentAuthorSpot; html: string; matrix: AffineMatrix; clipPath?: string
  start(): () => CapturedCourseTarget
  report(message: string): void
}) {
  const [mode, setMode] = useState<'local' | 'all' | null>(null)
  const [draft, preview] = useState('')
  const drag = useRef<Drag | null>(null)
  const source = useMemo(() => svgPathSource(html, spot), [html, spot])
  const d = draft || source?.observed.d || ''
  const points = useMemo(() => svgPathPoints(d), [d])
  if (!source || !points.length) return null
  const { x, y } = source.observed
  const screen = multiplyMatrices(matrix, [1, 0, 0, 1, -x, -y])
  const origin = transformPoint(matrix, { x: 0, y: 0 })
  const begin = (event: PointerEvent, index: number) => {
    if (event.button !== 0 || drag.current) return
    event.preventDefault()
    const point = points[index], inverse = invertMatrix(screen)
    const position = (e: PointerEvent) => transformPoint(inverse, { x: e.clientX, y: e.clientY })
    const initial = position(event)
    const finish = start()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = {
      id: event.pointerId,
      change(e) {
        const at = position(e)
        return point.move(point.x + Math.round((at.x - initial.x) * 100) / 100,
          point.y + Math.round((at.y - initial.y) * 100) / 100)
      },
      commit: value => commitProgramPath(finish(), spot, source, value, mode === 'local'),
    }
  }
  const cancel = () => { drag.current = null; preview('') }
  const end = async (event: PointerEvent) => {
    const gesture = drag.current
    if (gesture?.id !== event.pointerId) return
    const value = gesture.change(event)
    cancel()
    if (value === source.observed.d) return
    try { await gesture.commit(value) } catch (error) { report(error instanceof Error ? error.message : String(error)) }
  }
  return <div data-svg-path-editor="" style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 9 }}>
    <div className="canvas-label" style={{ fontSize: 12, lineHeight: '16px', top: Math.max(4, origin.y - 31), left: Math.max(8, Math.min(innerWidth - 220, origin.x)), transform: 'none', whiteSpace: 'nowrap' }}>
      {mode ? <button type="button" className="canvas-label__hidden" onClick={() => setMode(null)}>收起节点</button> : <>
        {source.local && source.shared && <button type="button" className="canvas-label__hidden" onClick={() => setMode('local')}>只改此处</button>}
        <button type="button" className="canvas-label__hidden" onClick={() => setMode('all')}>
          {source.shared ? '编辑共用路径 · ' + source.uses + ' 处引用' : '编辑路径节点'}
        </button>
      </>}
    </div>
    {mode && <svg width="100%" height="100%" style={{ clipPath }} fill="none" stroke="#1761db">
      <path d={d} transform={'matrix(' + screen.join(' ') + ')'} strokeWidth={2} vectorEffect="non-scaling-stroke" />
      {points.map((point, index) => {
        const pos = transformPoint(screen, point)
        return <g key={index}>
          {point.anchors.map((anchor, i) => {
            const at = transformPoint(screen, anchor)
            return <line key={i} x1={pos.x} y1={pos.y} x2={at.x} y2={at.y} strokeDasharray="4 3" />
          })}
          <circle cx={pos.x} cy={pos.y} r={5} strokeWidth={1.5} fill={point.kind === 'node' ? 'white' : '#ffd553'}
            aria-label={(point.kind === 'node' ? '路径节点 ' : '控制点 ') + (index + 1)}
            style={{ pointerEvents: 'all', touchAction: 'none', cursor: point.axis === 'x' ? 'ew-resize' : point.axis === 'y' ? 'ns-resize' : 'move' }}
            onPointerDown={event => begin(event, index)}
            onPointerMove={event => { if (drag.current?.id === event.pointerId) preview(drag.current.change(event)) }}
            onPointerUp={end} onLostPointerCapture={cancel} />
        </g>
      })}
    </svg>}
  </div>
}
