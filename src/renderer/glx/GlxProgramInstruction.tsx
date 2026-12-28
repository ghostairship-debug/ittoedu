import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, MousePointerClick, Sparkles, X } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { canvasDelta, canvasRecord } from '../../shared/html/v2/glxCanvasRows'
import { QuickBarButton, QuickBarLabel } from '../editing/quickbar/SelectionQuickBar'
import type { EditorHit } from './glxSourceEditing'
import type { InlinePlacement } from './glxInlineTarget'
import { GlxInlineBar } from './GlxInlineBar'

export function GlxProgramInstruction({ placement: p, hit, dx, dy, ready, files, onApply, onAsk, onCancel }: {
  placement: InlinePlacement; hit: EditorHit; dx: number; dy: number; ready?: boolean
  files?: ProjectData['files']; onApply(together: boolean): void
  onAsk(): void; onCancel(): void
}) {
  const anchor = useRef<HTMLDivElement>(null)
  const [together, setTogether] = useState(false)
  const box = hit.canvasRow
  const record = useMemo(() => box && files && canvasRecord(p.path, files, box), [box, files, p.path])
  const delta = box && record && canvasDelta(box, dx, dy)
  const selected = !dx && !dy
  const area = record?.area
  const x = p.x * p.frame.clientWidth, y = p.y * p.frame.clientHeight
  useLayoutEffect(() => {
    if (!ready) return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [ready, onCancel])
  return <>
    <div ref={anchor} className="glx-inline-outline glx-program-arrow" style={{
      left: p.left + x + Math.min(dx, 0), top: p.top + y + Math.min(dy, 0),
      width: Math.max(1, Math.abs(dx)), height: Math.max(1, Math.abs(dy)),
    }}>
      <svg aria-label="移动示意" width="100%" height="100%" overflow="visible">
        {box && delta && <g transform={'translate(' + (-x-Math.min(dx,0)) + ' ' + (-y-Math.min(dy,0)) +
          ') matrix(' + box.matrix.join(' ') + ')'} strokeWidth="2">
          <rect aria-label="移动后的图形" x={delta.dx} y={delta.dy} width={box.w} height={box.h}
            fill="currentColor" fillOpacity=".15" stroke="currentColor" vectorEffect="non-scaling-stroke" />
          {area && <rect aria-label="点击范围" x={area.x + (together ? delta.dx : 0)} y={area.y + (together ? delta.dy : 0)}
            width={area.w} height={area.h} fill="none" stroke="#e67d19" strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />}
        </g>}
        {!selected && <g transform={'translate(' + Math.max(-dx, 0) + ',' + Math.max(-dy, 0) + ') rotate(' + Math.atan2(dy, dx) * 180 / Math.PI + ')'}>
          <line x2={Math.hypot(dx, dy)} stroke="white" strokeWidth="6" />
          <line x2={Math.hypot(dx, dy)} stroke="currentColor" strokeDasharray="7 4" strokeWidth="3" />
          <circle r="6" fill="white" stroke="currentColor" strokeWidth="3" />
          <path transform={'translate(' + Math.hypot(dx, dy) + ')'} fill="currentColor" stroke="white" strokeWidth="1.5" d="M2 0 -17 -10 -13 0 -17 10Z" />
        </g>}
      </svg>
    </div>
    {ready && <GlxInlineBar anchor={anchor} hit={hit} label="程序移动示意">
      {record && delta ? <>
        <QuickBarLabel>{record.title} · {selected ? '拖动图形以移动' : 'Δ ' + delta.dx + ', ' + delta.dy}</QuickBarLabel>
        {!selected && area && <QuickBarButton icon={<MousePointerClick size={14} />} text="同移点击范围" label="同移点击范围"
          pressed={together} onClick={() => setTogether(!together)} />}
        {!selected && <QuickBarButton icon={<Check size={14} />} text="应用移动" label="应用移动"
          disabled={!delta.dx && !delta.dy} onClick={() => onApply(!!area && together)} />}
      </> : <QuickBarLabel>示意 · 未改稿</QuickBarLabel>}
      <QuickBarButton icon={<Sparkles size={14} />} text={selected ? 'AI 修改' : '让 AI 移到这里'} label={selected ? 'AI 修改' : '让 AI 移到这里'} onClick={onAsk} />
      <QuickBarButton icon={<X size={14} />} text="取消" label="取消移动示意" onClick={onCancel} />
    </GlxInlineBar>}
  </>
}
