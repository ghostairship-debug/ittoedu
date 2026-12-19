import { componentContainers } from '../../../../shared/contracts/component-platform/project'
import { frameContainsPoint, frameCorners, frameToSpaceMatrix, IDENTITY_MATRIX, invertMatrix, multiplyMatrices, transformPoint, translationMatrix, type AffineMatrix, type GeometryPoint } from '../../../../core/components/geometry'
import { componentClientMatrix } from '../../../../player/components/runtime/componentClientMatrix'
import { distanceToLinePoints, lineStrokeHit, resolveNativeLinePoints } from '../../../../shared/nativeLineGeometry'
import { shapeDataSchema } from '../../../../components/shape/data'
import type { ComponentFrame } from '../../../../shared/contracts/component-platform/frame'
import { componentDefinitionBuiltinKey, isComponentVisibleAtSurface, owningContainer, type ComponentContainer, type CourseProjectV10 } from '../../../../shared/contracts/component-platform/project'
import { groupCompositeBoundary } from '../../../../core/course/courseGroupDecoration'

export interface FreeObjectTarget {
  instanceId: string
  frame: ComponentFrame
  /** Visible member bounds in the original group's local coordinates; never an author frame. */
  contentBounds?: { x: number; y: number; width: number; height: number }
  ordinaryGroup?: boolean
  parentToSurface: AffineMatrix
  parent: ComponentContainer
  ancestors: string[]
  preserveAspectRatio: boolean
  resizeMode?: 'scale' | 'box' | 'viewport'
  stroke?: { points: GeometryPoint[]; width: number }
}
export interface FreeBounds { left: number; top: number; right: number; bottom: number; width: number; height: number }

function resizeMode(key: string | undefined, flow: boolean): FreeObjectTarget['resizeMode'] {
  if (key === 'guoling.html-program') return 'viewport'
  if (key === 'guoling.text' || flow) return 'box'
}

/** When the live viewport or a camera owns placement, measure its mapping.
 * An input ACK can change the author frame before paint. Remove only the
 * transform currently rendered, retaining the real parent and local frame. */
export function measuredFreeTarget(project: CourseProjectV10, id: string, element: HTMLElement | null | undefined, ancestors: string[] = []): FreeObjectTarget | null {
  const instance = project.instances[id], parent = owningContainer(project, id)
  if (!instance?.frame || !element || element.dataset.componentPlacement !== 'free' || !parent) return null
  const matrix = componentClientMatrix(element)
  if (!matrix) return null
  const css = /^matrix\(([^)]+)\)$/.exec(element.style.transform)?.[1].split(',').map(Number)
  const rendered: AffineMatrix = css?.length === 6 ? [css[0], css[1], css[2], css[3], css[4], css[5]] : instance.frame.transform
  const key = componentDefinitionBuiltinKey(project.definitions[instance.definitionId])
  return { instanceId: id, frame: instance.frame, parentToSurface: multiplyMatrices(matrix, invertMatrix(rendered)),
    parent, ancestors, ordinaryGroup: key === 'guoling.group' && !instance.container, preserveAspectRatio: key === 'guoling.image',
    resizeMode: resizeMode(key, instance.container?.kind === 'flow') }
}

/** Derived from the one author tree. No measured DOM bounds become author frames. */
export function freeSurfaceTargets(project: CourseProjectV10, surfaceId: string): FreeObjectTarget[] {
  const result: FreeObjectTarget[] = []
  const visit = (ids: string[], parent: ComponentContainer, matrix: AffineMatrix, ancestors: string[]) => {
    for (const id of ids) {
      const instance = project.instances[id]
      if (!instance) continue
      const key = componentDefinitionBuiltinKey(project.definitions[instance.definitionId])
      const imageData = instance.data && typeof instance.data === 'object' && !Array.isArray(instance.data) ? instance.data : null
      const shape = key === 'guoling.shape' ? shapeDataSchema.safeParse(instance.data) : null
      if (instance.frame) result.push({ instanceId: id, frame: instance.frame, parentToSurface: matrix, parent,
        ancestors, preserveAspectRatio: key === 'guoling.image' && imageData?.preserveAspectRatio !== false,
        ...(key === 'guoling.group' && !instance.container ? { ordinaryGroup: true } : {}),
        resizeMode: resizeMode(key, instance.container?.kind === 'flow'),
        ...(shape?.success && (shape.data.shapeType === 'line' || shape.data.shapeType === 'elbow-arrow') ? {
          stroke: { points: resolveNativeLinePoints(shape.data.lineGeometry, instance.frame.width, instance.frame.height, shape.data.shapeType), width: shape.data.style.borderWidth } } : {}) })
      if (!instance.container) visit(instance.childIds ?? [], { kind: 'instance', instanceId: id },
        instance.frame ? multiplyMatrices(matrix, instance.frame.transform) : matrix, [...ancestors, id])
    }
  }
  visit(project.global.underlay, { kind: 'global', plane: 'underlay' }, IDENTITY_MATRIX, [])
  const surface = componentContainers(project).find(value => value.id === surfaceId)
  if (surface) visit(surface.childIds, { kind: 'surface', surfaceId }, IDENTITY_MATRIX, [])
  visit(project.global.overlay, { kind: 'global', plane: 'overlay' }, IDENTITY_MATRIX, [])
  const byId = new Map(result.map(target => [target.instanceId, target]))
  for (const target of [...result].reverse()) {
    const instance = project.instances[target.instanceId]
    if (instance.container || componentDefinitionBuiltinKey(project.definitions[instance.definitionId]) !== 'guoling.group'
      || !instance.childIds?.length || groupCompositeBoundary(instance)
      || /^(inline-)?(flex|grid)$/.test(String(instance.style?.display ?? '')) || instance.flowLayout) continue
    // Authored background/border and clipped layout are real paint, not stale grouping whitespace.
    const painted = Object.entries(instance.style ?? {}).some(([key, value]) => {
      const name = key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()), text = String(value).trim()
      return /^(background|border|outline|box-shadow)/.test(name) && !['', 'none', 'transparent', '0', '0px', 'rgba(0, 0, 0, 0)'].includes(text)
    })
    if (painted) continue
    const children = instance.childIds.filter(id => isComponentVisibleAtSurface(project.instances[id], surfaceId))
    if (!children.length || children.some(id => !byId.has(id))) continue
    const bounds = pointsBounds(children.flatMap(id => [...frameCorners(freeTargetFrame(byId.get(id)!))]))
    if (bounds.width > 0 && bounds.height > 0) target.contentBounds = { x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height }
  }
  return result
}

export function freeTargetFrame(target: FreeObjectTarget): ComponentFrame {
  const bounds = target.contentBounds
  return bounds ? { width: bounds.width, height: bounds.height,
    transform: [...multiplyMatrices(target.frame.transform, translationMatrix(bounds.x, bounds.y))] } : target.frame
}
export function freeTargetBounds(target: FreeObjectTarget): FreeBounds {
  return pointsBounds(frameCorners(freeTargetFrame(target), target.parentToSurface))
}
export function pointsBounds(points: readonly GeometryPoint[]): FreeBounds {
  const left = Math.min(...points.map(value => value.x)), right = Math.max(...points.map(value => value.x))
  const top = Math.min(...points.map(value => value.y)), bottom = Math.max(...points.map(value => value.y))
  return { left, top, right, bottom, width: right - left, height: bottom - top }
}
export function freeSelectionBounds(targets: readonly FreeObjectTarget[]): FreeBounds | null {
  return targets.length ? pointsBounds(targets.flatMap(target => [...frameCorners(freeTargetFrame(target), target.parentToSurface)])) : null
}

/** Selecting a container excludes descendants so one gesture never transforms them twice. */
export function selectedFreeTargets(targets: readonly FreeObjectTarget[], ids: readonly string[]): FreeObjectTarget[] {
  const selected = new Set(ids)
  return targets.filter(target => selected.has(target.instanceId) && !target.ancestors.some(id => selected.has(id)))
}

/** A press inside a movable selection is still a possible drag. A plain
 * click can select the pressed member when the pointer is released. */
export function multiSelectionDragTargets(targets: readonly FreeObjectTarget[], ids: readonly string[], hitId: string,
  locked: (target: FreeObjectTarget) => boolean | undefined): FreeObjectTarget[] | undefined {
  if (ids.length < 2 || !ids.includes(hitId)) return
  const selected = selectedFreeTargets(targets, ids)
  if (selected.length === ids.length && !selected.some(locked)) return selected
}

/** Explicit group scope is used by layer and marquee operations. */
export function freeTargetAtEditingLevel(targets: readonly FreeObjectTarget[], instanceId: string, activeGroupId: string | null = null): FreeObjectTarget | null {
  const target = targets.find(value => value.instanceId === instanceId)
  return target && (!activeGroupId || target.ancestors.includes(activeGroupId)) ? target : null
}

/** The same visible group perimeter used by the selection chrome, measured in client pixels. */
export function hitFreeGroupEdge(targets: readonly FreeObjectTarget[], point: GeometryPoint, surfaceToPointer: AffineMatrix = IDENTITY_MATRIX): FreeObjectTarget | null {
  for (const target of [...targets].reverse()) {
    if (!target.ordinaryGroup) continue
    const corners = frameCorners(freeTargetFrame(target), multiplyMatrices(surfaceToPointer, target.parentToSurface))
    if (distanceToLinePoints(point, [...corners, corners[0]]) <= 4) return target
  }
  return null
}

/** Geometric fallback for native targets. Transparent group interiors contain no group hit. */
export function hitFreeObject(targets: readonly FreeObjectTarget[], point: GeometryPoint, surfaceToPointer: AffineMatrix = IDENTITY_MATRIX, activeGroupId: string | null = null): FreeObjectTarget | null {
  for (const target of [...targets].reverse()) {
    if (activeGroupId && !target.ancestors.includes(activeGroupId)) continue
    const matrix = frameToSpaceMatrix(target.frame, target.parentToSurface)
    if (matrix[0] * matrix[3] - matrix[1] * matrix[2] === 0) continue
    if (target.stroke) {
      const at = transformPoint(surfaceToPointer, point)
      const points = target.stroke.points.map(value => transformPoint(matrix, value))
      const hit = points.slice(1).some((end, index) => {
        const start = points[index]!, dx = end.x - start.x, dy = end.y - start.y, length = Math.hypot(dx, dy)
        if (!length) return false
        const nx = -dy / length, ny = dx / length
        const width = target.stroke!.width * Math.hypot(surfaceToPointer[0] * nx + surfaceToPointer[2] * ny, surfaceToPointer[1] * nx + surfaceToPointer[3] * ny)
        return lineStrokeHit(at, [transformPoint(surfaceToPointer, start), transformPoint(surfaceToPointer, end)], width, 1)
      })
      if (!hit) continue
    } else if (target.ordinaryGroup && target.contentBounds) {
      if (!hitFreeGroupEdge([target], transformPoint(surfaceToPointer, point), surfaceToPointer)) continue
    } else if (!frameContainsPoint(freeTargetFrame(target), point, target.parentToSurface)) continue
    return target
  }
  return null
}

/** A marquee contains visible geometry; partial overlap never silently selects a group's children. */
export function marqueeFreeTargets(targets: readonly FreeObjectTarget[], start: GeometryPoint, end: GeometryPoint, activeGroupId: string | null = null): string[] {
  const left = Math.min(start.x, end.x), right = Math.max(start.x, end.x)
  const top = Math.min(start.y, end.y), bottom = Math.max(start.y, end.y)
  if (right === left || bottom === top) return []
  const contained = targets.filter(target => {
    if (activeGroupId ? !target.ancestors.includes(activeGroupId) || target.ordinaryGroup : target.ancestors.length > 0) return false
    return frameCorners(freeTargetFrame(target), target.parentToSurface).every(point => point.x >= left && point.x <= right && point.y >= top && point.y <= bottom)
  })
  const selected = new Set(contained.map(target => target.instanceId))
  return contained.filter(target => !target.ancestors.some(id => selected.has(id))).map(target => target.instanceId)
}

export function sameFreeTarget(a: FreeObjectTarget, b: FreeObjectTarget): boolean {
  return a.instanceId === b.instanceId && a.frame.width === b.frame.width && a.frame.height === b.frame.height
    && a.frame.transform.every((value, i) => value === b.frame.transform[i])
    && a.parentToSurface.every((value, i) => value === b.parentToSurface[i])
    && JSON.stringify(a.contentBounds) === JSON.stringify(b.contentBounds)
    && JSON.stringify(a.parent) === JSON.stringify(b.parent)
}

export function ownerOfSelection(project: CourseProjectV10, ids: readonly string[]): ComponentContainer | null {
  const owners = ids.map(id => owningContainer(project, id))
  const owner = owners[0]
  return owner && owners.every(value => JSON.stringify(value) === JSON.stringify(owner)) ? owner : null
}
