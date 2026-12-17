import { componentContainerForInstance, componentSurface, containerChildIds, owningContainer, type ComponentContainer, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import type { ComponentFrame } from '../../shared/contracts/component-platform/frame'
import type { ProfessionalElementOrigin } from './professionalElementDefaults'
import { frameCorners, translateFrame } from '../components/geometry'

export interface CourseInsertionFrameOptions {
  x?: number; y?: number; width?: number; height?: number
  center?: { x: number; y: number }
  container?: ComponentContainer
  origin?: ProfessionalElementOrigin
}

/** Shared frame policy for insertion and copy; it does not prepare or move objects. */
export function courseInsertionFrame(target: { project: CourseProjectV10; surfaceId: string | null; instanceId?: string | null },
  width: number, height: number, options: CourseInsertionFrameOptions): ComponentFrame {
  const requested = options.container?.kind === 'instance' ? componentSurface(target.project, options.container.instanceId)
    : options.container?.kind === 'surface' ? componentSurface(target.project, options.container.surfaceId) : undefined
  const surface = requested ?? (target.surfaceId ? componentSurface(target.project, target.surfaceId)
    : target.instanceId ? componentContainerForInstance(target.project, target.instanceId) : undefined)
  const size = surface?.designSize ?? { width: 1280, height: 720 }
  const actualWidth = options.width ?? width, actualHeight = options.height ?? height
  return { width: actualWidth, height: actualHeight,
    transform: [1, 0, 0, 1, options.x ?? (options.center ? options.center.x - actualWidth / 2 : options.origin === 'slide-authoring' ? 80 : surface?.kind === 'slide' ? (size.width - actualWidth) / 2 : 0),
      options.y ?? (options.center ? options.center.y - actualHeight / 2 : options.origin === 'slide-authoring' ? 80 : surface?.kind === 'slide' ? (size.height - actualHeight) / 2 : 0)] }
}

export interface CourseInsertionDiagnostic {
  level: 'warning'
  code: 'insertion-overlap'
  message: string
  repairable: true
}

function bounds(frame: ComponentFrame) {
  const corners = frameCorners(frame)
  return { left: Math.min(...corners.map(point => point.x)), right: Math.max(...corners.map(point => point.x)),
    top: Math.min(...corners.map(point => point.y)), bottom: Math.max(...corners.map(point => point.y)) }
}

export function hasExplicitCourseInsertionPosition(options: CourseInsertionFrameOptions): boolean {
  return options.x !== undefined || options.y !== undefined || options.center !== undefined
}

/** Only document section ancestors belong to the Flow reading list; an ordinary stage does not. */
export function courseInsertionUsesFlowBody(project: CourseProjectV10, destination: ComponentContainer): boolean {
  let container: ComponentContainer | null = destination
  while (container?.kind === 'instance') {
    const parent = project.instances[container.instanceId], definition = parent && project.definitions[parent.definitionId]
    if (parent?.container) return parent.container.kind === 'flow'
    if (definition?.implementation.kind !== 'builtin' || definition.implementation.key !== 'guoling.document-block') return false
    container = owningContainer(project, container.instanceId)
  }
  return container?.kind === 'surface' && componentSurface(project, container.surfaceId)?.kind === 'flow'
}

/** Free-frame insertion owner. Reserve explicit/measured positions and move only unpositioned new objects. */
export function placeCourseInsertionFrames(project: CourseProjectV10, container: ComponentContainer,
  items: readonly { frame?: ComponentFrame; automatic?: boolean }[], options: {
    flowPaper?: boolean
    viewport?: { width: number; height: number }
  } = {}): {
    frames: (ComponentFrame | undefined)[]; diagnostics: CourseInsertionDiagnostic[]
  } {
  const surface = container.kind === 'surface' ? componentSurface(project, container.surfaceId)
    : container.kind === 'instance' ? componentSurface(project, container.instanceId) : undefined
  // Reading order owns Flow body placement. Paper overlays are a distinct free-frame plane.
  if (!options.flowPaper && courseInsertionUsesFlowBody(project, container)) return { frames: items.map(item => item.frame), diagnostics: [] }
  const size = options.viewport ?? surface?.designSize ?? (container.kind === 'instance' ? project.instances[container.instanceId]?.frame : undefined)
  const occupied = containerChildIds(project, container).flatMap(id => {
    const instance = project.instances[id]
    return instance?.frame && (!options.flowPaper || instance.flowPlacement?.space === 'paper' && instance.flowPlacement.plane === 'overlay') ? [bounds(instance.frame)] : []
  })
  occupied.push(...items.flatMap(item => item.frame && !item.automatic ? [bounds(item.frame)] : []))
  const diagnostics: CourseInsertionDiagnostic[] = []
  const frames = items.map(item => {
    if (!item.frame || !item.automatic) return item.frame
    const proposed = bounds(item.frame), width = proposed.right - proposed.left, height = proposed.bottom - proposed.top
    const clear = (left: number, top: number) => (!size || left >= 0 && top >= 0 && left + width <= size.width && top + height <= size.height)
      && occupied.every(box => left + width <= box.left || left >= box.right || top + height <= box.top || top >= box.bottom)
    const xs = [...new Set([proposed.left, 0, ...occupied.map(box => box.right)])]
    const ys = [...new Set([proposed.top, 0, ...occupied.map(box => box.bottom)])]
    const candidates = xs.flatMap(left => ys.map(top => ({ left, top })))
      .sort((a, b) => Math.hypot(a.left - proposed.left, a.top - proposed.top) - Math.hypot(b.left - proposed.left, b.top - proposed.top))
    const position = candidates.find(candidate => clear(candidate.left, candidate.top))
    if (!position) diagnostics.push({ level: 'warning', code: 'insertion-overlap', repairable: true,
      message: `当前容器${size ? ` (0,0)–(${size.width},${size.height})` : ''}没有可用空位；新内容边界 (${proposed.left},${proposed.top})–(${proposed.right},${proposed.bottom}) 暂留默认位置，可能遮挡原内容，布局待修。原对象未移动；请按本次构图调整新对象的 frame 或在原范围重新装配，不能把本回执当成自动排版已完成。` })
    const frame = position ? translateFrame(item.frame, { x: position.left - proposed.left, y: position.top - proposed.top }) : item.frame
    occupied.push(bounds(frame))
    return frame
  })
  return { frames, diagnostics }
}
