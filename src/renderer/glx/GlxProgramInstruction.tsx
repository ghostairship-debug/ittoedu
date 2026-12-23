import { useLayoutEffect, useRef } from 'react'
import { Sparkles, X } from 'lucide-react'
import { QuickBarButton, QuickBarLabel } from '../editing/quickbar/SelectionQuickBar'
import type { EditorHit } from './glxSourceEditing'
import type { InlinePlacement } from './glxInlineTarget'
import { GlxInlineBar } from './GlxInlineBar'

export function GlxProgramInstruction({ placement: p, hit, dx, dy, ready, onAsk, onCancel }: {
  placement: InlinePlacement; hit: EditorHit; dx: number; dy: number; ready?: boolean
  onAsk(): void; onCancel(): void
}) {
  const anchor = useRef<HTMLDivElement>(null)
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
        <g transform={'translate(' + Math.max(-dx, 0) + ',' + Math.max(-dy, 0) + ') rotate(' + Math.atan2(dy, dx) * 180 / Math.PI + ')'}>
          <line x2={Math.hypot(dx, dy)} stroke="white" strokeWidth="6" />
          <line x2={Math.hypot(dx, dy)} stroke="currentColor" strokeDasharray="7 4" strokeWidth="3" />
          <circle r="6" fill="white" stroke="currentColor" strokeWidth="3" />
          <path transform={'translate(' + Math.hypot(dx, dy) + ')'} fill="currentColor" stroke="white" strokeWidth="1.5" d="M2 0 -17 -10 -13 0 -17 10Z" />
        </g>
      </svg>
    </div>
    {ready && <GlxInlineBar anchor={anchor} hit={hit} label="程序移动示意">
      <QuickBarLabel>示意 · 未改稿</QuickBarLabel>
      <QuickBarButton icon={<Sparkles size={14} />} text="让 AI 移到这里" label="让 AI 移到这里" onClick={onAsk} />
      <QuickBarButton icon={<X size={14} />} text="取消" label="取消移动示意" onClick={onCancel} />
    </GlxInlineBar>}
  </>
}
