import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { ComponentFrame, CourseProjectV10 } from '../../../shared/contracts/component-platform'
import { componentDefinitionBuiltinKey, componentIsLocked, isComponentVisibleAtSurface } from '../../../shared/contracts/component-platform/project'
import { frameCorners, IDENTITY_MATRIX, invertMatrix, multiplyMatrices, transformPoint, type AffineMatrix } from '../../../core/components/geometry'
import { componentClientMatrix } from '../../../player/components/runtime/componentClientMatrix'
import { freeTargetFrame, type FreeObjectTarget } from '../../componentPlatform/surfaces/slide/targets'
import { selectionMatchesSpot, type CourseInteractionSelection } from '../../documents/interactionSelection'
import type { ComponentAuthorSpot } from '../../../shared/contracts/component-platform/runtime'

export function authorSpotIsWholeNative(project: CourseProjectV10, spot: ComponentAuthorSpot): boolean {
  const instance = project.instances[spot.instanceId], key = instance && componentDefinitionBuiltinKey(project.definitions[instance.definitionId])
  return key === 'guoling.text' && spot.dataPath?.length === 1 && spot.dataPath[0] === 'content'
    || key === 'guoling.image' && spot.kind === 'image'
    || key === 'guoling.formula' && spot.dataPath?.[0] === 'formula'
}

/** Fields inside an HTML viewport can remain registered below its scroll
 * fold. Clip the guide in its own SVG coordinates, never the live content. */
export function fieldViewportClip(element: HTMLElement, matrix: AffineMatrix) {
  const corners = frameCorners({ width: element.clientWidth, height: element.clientHeight, transform: IDENTITY_MATRIX }, matrix)
  return 'polygon(' + corners.map(({ x, y }) => x + 'px ' + y + 'px').join(',') + ')'
}

interface OutlineMark { id: string; kind: 'object' | 'field'; points: string; locked: boolean; stroke: string; clip?: string }
interface OutlineLayer { svg: SVGSVGElement; marks: Map<string, SVGPolygonElement> }

/** Compose each passive outline with its target, using the browser's paint order and alpha. */
export function CanvasEditableOutlines({ project, surfaceId, targets, fields = [], selection, hoveredId, hoveredFieldId, outlineHost, surfaceElement }: {
  project: CourseProjectV10; surfaceId: string; targets: readonly FreeObjectTarget[]
  fields?: readonly { spot: ComponentAuthorSpot; frame: ComponentFrame; parentToSurface?: AffineMatrix }[]
  selection?: CourseInteractionSelection | null; hoveredId?: string | null; hoveredFieldId?: string | null
  outlineHost(id: string): HTMLElement | null | undefined
  surfaceElement: RefObject<HTMLElement | null>
}) {
  const layers = useRef(new Map<HTMLElement, OutlineLayer>())
  useLayoutEffect(() => {
    const liveLayers = layers.current
    return () => { for (const { svg } of liveLayers.values()) svg.remove(); liveLayers.clear() }
  }, [])

  const paint = () => {
    const surface = surfaceElement.current
    const surfaceToClient = surface && componentClientMatrix(surface)
    const selected = selection?.kind === 'objects' ? new Set(selection.instanceIds) : new Set<string>()
    const visible = (id: string) => Boolean(project.instances[id] && isComponentVisibleAtSurface(project.instances[id], surfaceId))
    const wholeField = selection?.kind === 'author-field' ? fields.find(value => selectionMatchesSpot(selection, value.spot) && authorSpotIsWholeNative(project, value.spot))?.spot.instanceId : undefined
    const outlines = new Map<HTMLElement, { local: AffineMatrix; marks: OutlineMark[] }>()
    const mark = (instanceId: string, id: string, frame: ComponentFrame, matrix: AffineMatrix, kind: 'object' | 'field', hovered: boolean, clipped = false) => {
      const host = outlineHost(instanceId)
      if (!surfaceToClient || !host || !surface?.contains(host) || host === surface) return
      let draw = outlines.get(host)
      if (!draw) {
        const toClient = componentClientMatrix(host)
        if (!toClient) return
        const paddingToClient = multiplyMatrices(toClient, [1, 0, 0, 1, host.clientLeft, host.clientTop])
        draw = { local: multiplyMatrices(invertMatrix(paddingToClient), surfaceToClient), marks: [] }
        outlines.set(host, draw)
      }
      const points = frameCorners(frame, matrix).map(point => transformPoint(draw.local, point))
      const locked = componentIsLocked(project, instanceId)
      draw.marks.push({ id, kind, points: points.map(point => `${point.x},${point.y}`).join(' '), locked,
        clip: clipped ? fieldViewportClip(host, IDENTITY_MATRIX) : undefined,
        stroke: hovered ? 'rgba(37,99,235,.55)' : locked ? 'rgba(100,116,139,.4)' : 'rgba(37,99,235,.26)' })
    }
    for (const target of targets) {
      const id = target.instanceId
      if (selected.has(id) || wholeField === id || ![id, ...target.ancestors].every(visible)
        || project.definitions[project.instances[id].definitionId]?.role === 'behavior') continue
      mark(id, `object:${id}`, freeTargetFrame(target), target.parentToSurface, 'object', id === hoveredId)
    }
    for (const { spot, frame, parentToSurface } of fields) {
      const selectedRun = selectionMatchesSpot(selection, spot)
      if (!visible(spot.instanceId) || authorSpotIsWholeNative(project, spot) || selectedRun && !spot.geometry?.textBlock) continue
      mark(spot.instanceId, `field:${spot.id}`, frame, parentToSurface ?? IDENTITY_MATRIX, 'field', selectedRun || spot.id === hoveredFieldId,
        spot.binding?.kind === 'dom')
    }

    for (const [host, { marks }] of outlines) {
      let layer = layers.current.get(host)
      if (!layer) {
        const svg = host.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg')
        svg.setAttribute('class', 'canvas-editable-outlines')
        svg.setAttribute('data-testid', 'canvas-editable-outlines')
        svg.setAttribute('aria-hidden', 'true')
        svg.setAttribute('width', '100%'); svg.setAttribute('height', '100%')
        Object.assign(svg.style, { position: 'absolute', inset: '0', overflow: 'visible', pointerEvents: 'none', zIndex: '12' })
        host.append(svg)
        layer = { svg, marks: new Map() }; layers.current.set(host, layer)
      }
      const painted = new Set<string>()
      for (const mark of marks) {
        painted.add(mark.id)
        let polygon = layer.marks.get(mark.id)
        if (!polygon) {
          polygon = host.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'polygon')
          polygon.dataset.editableOutline = mark.kind; polygon.dataset.editableTarget = mark.id
          polygon.setAttribute('fill', 'none'); polygon.setAttribute('stroke-width', '1')
          polygon.setAttribute('stroke-dasharray', '4 3'); polygon.setAttribute('vector-effect', 'non-scaling-stroke')
          layer.svg.append(polygon); layer.marks.set(mark.id, polygon)
        }
        if (mark.locked) polygon.dataset.restricted = 'true'
        else delete polygon.dataset.restricted
        if (polygon.style.clipPath !== (mark.clip ?? '')) polygon.style.clipPath = mark.clip ?? ''
        if (polygon.getAttribute('points') !== mark.points) polygon.setAttribute('points', mark.points)
        if (polygon.getAttribute('stroke') !== mark.stroke) polygon.setAttribute('stroke', mark.stroke)
      }
      for (const [id, polygon] of layer.marks) if (!painted.has(id)) {
        polygon.remove(); layer.marks.delete(id)
      }
    }
    for (const [host, { svg }] of layers.current) if (!outlines.has(host)) {
      svg.remove(); layers.current.delete(host)
    }
  }
  useLayoutEffect(() => {
    if (surfaceElement.current) { paint(); return }
    // A parent DOM ref can be attached after its children's layout effects.
    let active = true
    queueMicrotask(() => { if (active) paint() })
    return () => { active = false }
  })
  return null
}
