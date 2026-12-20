import { Move } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { invertMatrix, multiplyMatrices, transformPoint, transformVector } from '../../core/components/geometry'
import { componentClientMatrix } from '../../player/components/runtime/componentClientMatrix'
import type { ComponentCanvasRow } from '../../shared/contracts/component-platform/runtime'
import type { ProgramDataRows } from '../../shared/html/programDataRows'
import { changeProgramRoute, type ProgramRouteSource } from '../course/programRouteCommands'
import { useEditorStore } from '../store/editorStore'

type Box = NonNullable<ComponentCanvasRow['box']>
type Props = { box: Box; root: HTMLElement; row: ProgramDataRows['rows'][number]; source: ProgramRouteSource }

export function ProgramCanvasMove({ box, root, row, source }: Props) {
  const view = useEditorStore(state => state.courseView)
  const blocked = useEditorStore(state => state.editingScope === 'global' || state.canvasMode !== 'edit')
  const [dismissed, dismiss] = useState<Box>()
  const [proposal, propose] = useState<{ box: Box; dx: number; dy: number; ready: boolean }>()
  const [together, check] = useState(false)
  const [busy, setBusy] = useState(false)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const close = () => dismiss(box)
    const outside = (e: Event) => { if (!host.current?.contains(e.target as Node)) close() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', key)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', outside, true)
    return () => {
      drag.current = null
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', key)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', outside, true)
    }
  }, [box])
  const x = row.offsets?.x ?? row.fields.find(field => field.key === 'x' && !field.source && field.value === box.x)
  const y = row.offsets?.y ?? row.fields.find(field => field.key === 'y' && !field.source && field.value === box.y)
  if (blocked || view.snapshot?.humanEditingBlocked || dismissed === box || !root.isConnected ||
      typeof x?.value !== 'number' || typeof y?.value !== 'number') return null
  const outer = componentClientMatrix(root)
  if (!outer) return null
  const matrix = multiplyMatrices(outer, box.matrix)
  if (matrix[0] * matrix[3] === matrix[1] * matrix[2]) return null
  const { dx, dy, ready } = proposal?.box === box ? proposal : { dx: 0, dy: 0, ready: false }
  const handle = transformPoint(matrix, { x: box.w / 2 + dx, y: dy })
  const area = x.area && y.area && x.area.group === y.area.group ? { x: x.area, y: y.area } : undefined
  const update = (event: PointerEvent, end: boolean) => {
    const start = drag.current
    if (!start || event.pointerId !== start.id) return
    if (end) drag.current = null
    const delta = transformVector(invertMatrix(matrix), { x: event.clientX - start.x, y: event.clientY - start.y })
    const dx = Math.round(delta.x), dy = Math.round(delta.y)
    propose(dx || dy ? { box, dx, dy, ready: end } : undefined)
  }
  const apply = async () => {
    setBusy(true)
    try {
      if (await changeProgramRoute(view, source, { kind: 'move', group: source.list!.key, id: row.id,
        dx, dy, moveArea: together ? area?.x.group : undefined })) dismiss(box)
    } finally { setBusy(false) }
  }
  return createPortal(<div className="program-canvas-move" ref={host} onClick={event => event.stopPropagation()}>
    <svg width="100%" height="100%">
      <g transform={'matrix(' + matrix.join(' ') + ')'}>
        <rect x={dx} y={dy} width={box.w} height={box.h} vectorEffect="non-scaling-stroke"
          stroke="#067b61" strokeWidth="2" fill={dx || dy ? '#22c79740' : 'none'} />
        {area && (dx || dy) !== 0 && <rect x={area.x.origin - x.value + (together ? dx : 0)}
          y={area.y.origin - y.value + (together ? dy : 0)} width={area.x.size} height={area.y.size}
          vectorEffect="non-scaling-stroke" stroke="#1760bc" strokeDasharray="5 3" strokeWidth="2" fill="none" />}
      </g>
    </svg>
    <button className="program-canvas-move__handle" type="button" style={{ left: handle.x, top: handle.y }}
      aria-label={'移动数据「' + row.title + '」'} title={'只移动「' + row.title + '」，拖动画布其他位置可移动整图'} disabled={busy}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        if (proposal?.box !== box) check(false)
        const offset = transformVector(matrix, { x: dx, y: dy })
        drag.current = { id: event.pointerId, x: event.clientX - offset.x, y: event.clientY - offset.y }
      }}
      onPointerMove={event => update(event, false)} onPointerUp={event => update(event, true)}
      onLostPointerCapture={() => { if (drag.current) { drag.current = null; propose(undefined) } }}>
      <Move size={16} />
    </button>
    {ready && <div className="program-canvas-move__confirm" style={{
      left: Math.max(6, Math.min(innerWidth - 252, handle.x - 123)),
      top: handle.y > 145 ? handle.y - 140 : Math.max(6, handle.y + 20),
    }}>
      <strong>{row.title} · x {Number((box.x + dx).toFixed(2))}，y {Number((box.y + dy).toFixed(2))}</strong>
      {area && <label><input type="checkbox" checked={together} onChange={event => check(event.target.checked)} />
        同移点击范围 · {area.x.name}（蓝色虚线）</label>}
      <div className="program-route__actions">
        <button type="button" className="secondary-button" disabled={busy} onClick={() => dismiss(box)}>取消</button>
        <button type="button" className="primary-button" disabled={busy} onClick={() => void apply()}>应用移动</button>
      </div>
    </div>}
  </div>, document.body)
}
