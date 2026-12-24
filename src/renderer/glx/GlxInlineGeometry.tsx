import { useLayoutEffect, useMemo, type RefObject } from 'react'
import { inspectHtmlSource } from '../../shared/html/htmlSourceStructure'
import { surfaceRotation } from './glxSurfaceGeometry'
import { GlxResizeHandle } from './GlxResizeHandle'
import type { InlinePlacement } from './glxInlineTarget'
import { elementAt, type EditorHit } from './glxSourceEditing'

// The host viewport owns keyboard focus. Keep a held arrow sequence as one
// gesture, just like pointer motion, and submit once when the key is released.
export function GlxInlineGeometry({ placement, hit, anchor, onMove, onResize, onError, onCancel }: {
  placement: InlinePlacement; hit: EditorHit; anchor: RefObject<HTMLDivElement | null>
  onMove(x:number, y:number): void; onResize?(source:string): void
  onError(message:string): void; onCancel(): void
}) {
  const { frame, source, sx, sy } = placement
  const canScale = onResize && hit.resize && !('issue' in hit.resize) && !surfaceRotation(frame) && Math.abs(sx - sy) < .01
  const tree = useMemo(() => canScale && inspectHtmlSource(source), [canScale, source])
  useLayoutEffect(() => {
    const node = anchor.current, viewport = frame.closest<HTMLElement>('.glx-surface-viewport')
    if (!node || !viewport || hit.liveBox?.movable === false) return
    let x = 0, y = 0
    const adjust = (e: KeyboardEvent) => {
      if (e.target !== viewport || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); return }
      const step = e.shiftKey ? 10 : 1
      if (e.key === 'ArrowLeft') x -= step
      else if (e.key === 'ArrowRight') x += step
      else if (e.key === 'ArrowUp') y -= step
      else if (e.key === 'ArrowDown') y += step
      else return
      e.preventDefault(); e.stopPropagation()
      node.style.translate = x + 'px ' + y + 'px'
    }
    const end = (e: KeyboardEvent) => {
      if (!e.key.startsWith('Arrow') || !x && !y) return
      onMove(x, y)
      x = y = 0
    }
    viewport.addEventListener('keydown', adjust)
    viewport.addEventListener('keyup', end)
    return () => {
      viewport.removeEventListener('keydown', adjust)
      viewport.removeEventListener('keyup', end)
      node.style.translate = ''
    }
  }, [frame, hit, anchor])

  if (!tree || !onResize || hit.liveBox?.movable === false ||
    !hit.liveBox && !elementAt(tree, hit.box, hit.imageIndex)) return null
  // GlxResizeHandle operates in client pixels. Place it in a local unscaled
  // layer so the handle remains the same size at every page zoom.
  return <div className="glx-inline-resize" style={{ left: placement.left, top: placement.top,
    width: frame.clientWidth * sx, height: frame.clientHeight * sy, transform:'scale(' + (1 / sx) + ')' }}>
    <GlxResizeHandle frame={frame} hit={hit} source={source} tree={tree} scale={sx} onCommit={onResize} onError={onError} />
  </div>
}
