import { frameCorners, IDENTITY_MATRIX, multiplyMatrices, type AffineMatrix, type GeometryPoint } from '../../../core/components/geometry'
import { componentClientMatrix } from '../../../player/components/runtime/componentClientMatrix'
import { fieldViewportClip } from './CanvasEditableOutlines'
import { visibleBounds } from '../../editing/quickbar/placeQuickBar'
import { freeSelectionBounds, type FreeObjectTarget, type FreeResizeHandle } from '../../componentPlatform/surfaces/slide'
import { freeTargetFrame } from '../../componentPlatform/surfaces/slide/targets'

const spatialViewport = (element?: HTMLElement | null) =>
  element?.closest('[data-component-spatial-world]')?.closest<HTMLElement>('[data-component-container-preview]')

/** A fixed selection overlay is outside the region's native overflow clip.
 * Restore that clip on its chrome and handles, leaving the actual frame intact. */
export function spatialSelectionClip(ids: readonly string[], host: (id: string) => HTMLElement | null | undefined,
  clientToLocal: AffineMatrix = IDENTITY_MATRIX) {
  const viewport = ids.length && spatialViewport(host(ids[0]))
  if (!viewport || !ids.every(id => viewport.contains(host(id) ?? null))) return
  const matrix = componentClientMatrix(viewport)
  if (matrix) return fieldViewportClip(viewport, multiplyMatrices(clientToLocal, matrix))
}

export function spatialSelectionBounds(element?: HTMLElement | null) {
  if (!element || !spatialViewport(element)) return
  const { left, top, right, bottom } = visibleBounds(element)
  return { left, top, width: right - left, height: bottom - top }
}

export function slideSelectionChrome(targets: readonly FreeObjectTarget[], scale = 1) {
  if (!targets.length) return null
  const bounds = freeSelectionBounds(targets)!
  const corners = targets.length === 1 ? frameCorners(freeTargetFrame(targets[0]), targets[0].parentToSurface) : [
    { x: bounds.left, y: bounds.top }, { x: bounds.right, y: bounds.top },
    { x: bounds.right, y: bounds.bottom }, { x: bounds.left, y: bounds.bottom },
  ]
  const [nw, ne, se, sw] = corners
  const mid = (a: GeometryPoint, b: GeometryPoint) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
  const n = mid(nw, ne), s = mid(sw, se), center = mid(n, s)
  const length = Math.hypot(n.x - center.x, n.y - center.y)
  const distance = 28 / scale
  const rotation = length ? { x: n.x + (n.x - center.x) / length * distance, y: n.y + (n.y - center.y) / length * distance } : { x: n.x, y: n.y - distance }
  return { corners, points: { nw, n, ne, e: mid(ne, se), se, s, sw, w: mid(nw, sw), rotate: rotation } }
}
/** Chrome only. All handles route through the workspace's single affine owner. */
export function selectionResizeCursor(direction: FreeResizeHandle): string {
  return direction === 'n' || direction === 's' ? 'ns-resize' : direction === 'e' || direction === 'w' ? 'ew-resize'
    : direction === 'nw' || direction === 'se' ? 'nwse-resize' : 'nesw-resize'
}

export function selectionHandleGesture(handle: FreeResizeHandle | 'rotate' | 'move' | null) {
  return { mode: handle === 'rotate' ? 'rotate' as const : handle && handle !== 'move' ? 'resize' as const : 'drag' as const,
    handle: handle && handle !== 'move' && handle !== 'rotate' ? handle : undefined }
}

export function SlideLayerSelectionOverlay({ targets, scale, surfaceToPointer, lineHandles, clipPath, movable, resizable = true, rotatable = true }: {
  targets: readonly FreeObjectTarget[]; scale: number; surfaceToPointer?: AffineMatrix; lineHandles?: boolean; clipPath?: string; movable?: boolean; resizable?: boolean; rotatable?: boolean
}) {
  const overlay = slideSelectionChrome(surfaceToPointer ? targets.map(target => ({ ...target, parentToSurface: multiplyMatrices(surfaceToPointer, target.parentToSurface) })) : targets, surfaceToPointer ? 1 : scale)
  if (!overlay) return null
  const pixelScale = surfaceToPointer ? 1 : scale
  const size = 8 / pixelScale
  return <div className="teacher-controller-overlay" data-testid="slide-layer-selection-overlay" aria-hidden="true" style={{ position: surfaceToPointer ? 'fixed' : 'absolute', inset: 0, pointerEvents: 'none', clipPath }}>
    <svg width="100%" height="100%" style={{ overflow: 'visible', position: 'absolute' }}>
      <polygon points={overlay.corners.map(p => p.x + ',' + p.y).join(' ')} fill="none" stroke="#2563eb" strokeWidth={1 / pixelScale} />
      {movable && !lineHandles && <polygon data-handle="move" points={overlay.corners.map(p => p.x + ',' + p.y).join(' ')} fill="none" stroke="transparent"
        strokeWidth={8 / pixelScale} style={{ pointerEvents: 'stroke', cursor: 'move' }} />}
      {movable && !resizable && !rotatable && !lineHandles && <circle data-handle="move" cx={overlay.points.n.x} cy={overlay.points.n.y} r={5 / pixelScale}
        fill="#fff" stroke="#2563eb" strokeWidth={1 / pixelScale} style={{ pointerEvents: 'auto', cursor: 'move' }} />}
      {rotatable && <line x1={overlay.points.n.x} y1={overlay.points.n.y} x2={overlay.points.rotate.x} y2={overlay.points.rotate.y} stroke="#2563eb" strokeWidth={1 / pixelScale} />}
    </svg>
    {(Object.entries(overlay.points) as [FreeResizeHandle | 'rotate', GeometryPoint][]).filter(([direction]) => direction === 'rotate' ? rotatable : resizable && !lineHandles).map(([direction, p]) => <div key={direction}
      className="teacher-controller-overlay__handle" data-handle={direction}
      style={{ position: surfaceToPointer ? 'fixed' : 'absolute', left: p.x - size / 2, top: p.y - size / 2, width: size, height: size,
        pointerEvents: 'auto', cursor: direction === 'rotate' ? 'grab' : selectionResizeCursor(direction), borderRadius: direction === 'rotate' ? '50%' : undefined }} />)}
  </div>
}
