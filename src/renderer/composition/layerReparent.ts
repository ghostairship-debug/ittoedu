import { composeMatrices, invertMatrix, translationMatrix, type AffineMatrix } from '../../core/components/geometry'
import { courseObjectMoveEdits, sameContainer } from '../../core/course/courseObjectEdits'
import { componentClientMatrix } from '../../player/components/runtime/componentClientMatrix'
import { componentContainerForInstance, componentSurface, owningContainer,
  type ComponentContainer, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import { isOrdinaryEditingGroup } from '../documents/containerEditingContext'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'

function objectBox(root: HTMLElement, id: string) {
  const key = CSS.escape(id)
  return root.querySelector<HTMLElement>(`[data-component-instance="${key}"],[data-component-object="${key}"],[data-component-spatial-world] [data-component-instance-id="${key}"]`)
}

function childPlane(root: HTMLElement, project: CourseProjectV10, id: string, active: string): AffineMatrix | null {
  const surface = componentSurface(project, id)
  const region = id === active || !surface ? root : root.querySelector<HTMLElement>(`[data-component-surface="${CSS.escape(id)}"]`)
  if (!region) return null
  if (surface?.kind === 'spatial') {
    // The world is a zero-sized transform origin, including when it has no
    // children. Use the painted camera, not the stored home pose.
    const world = region.querySelector<HTMLElement>(id === active ? '[data-spatial-world]' : '[data-component-spatial-world]')
    const parent = world?.parentElement && componentClientMatrix(world.parentElement)
    if (!world || !parent) return null
    const m = new DOMMatrixReadOnly(world.style.transform)
    return composeMatrices(parent, [m.a, m.b, m.c, m.d, m.e, m.f])
  }
  const plane = surface?.kind === 'flow'
    ? region.querySelector<HTMLElement>(id === active ? '.flow-paper' : '[data-component-flow-plane="paper-overlay"]')
    : surface?.kind === 'slide'
      ? region.querySelector<HTMLElement>(id === active ? '.canvas-stage--authoring' : '[data-playback-content]')
      : objectBox(root, id)
  const matrix = plane && componentClientMatrix(plane)
  return plane && matrix && composeMatrices(matrix, translationMatrix(plane.clientLeft, plane.clientTop))
}

/** Layer-list drops never promote local objects to the shared planes or
 * implicitly change the reading list. An explicit Flow target is the paper. */
export function reparentVisibleLayer(target: CapturedCourseTarget, id: string, dest: ComponentContainer, index: number) {
  const { project, surfaceId, rootInstanceId } = target
  const active = surfaceId ?? rootInstanceId
  const item = project.instances[id]
  if (dest.kind !== 'instance' || !active || !item?.frame) throw new Error('请选择同页的自由对象和目标区域。')
  const parentId = dest.instanceId
  const within = (child: string) => {
    while (child !== active) {
      const owner = owningContainer(project, child)
      if (owner?.kind !== 'instance') return false
      child = owner.instanceId
    }
    return true
  }
  if (!within(id) || !within(parentId)) throw new Error('全局层和当前页的对象须分别调整。')
  const surface = componentSurface(project, parentId)
  if (!surface && parentId !== active && !isOrdinaryEditingGroup(project, parentId))
    throw new Error('请移入编组或页面区域。')
  const from = owningContainer(project, id)
  if (sameContainer(from, dest)) return []
  const sourceSurface = componentContainerForInstance(project, id)
  if (sourceSurface?.kind === 'flow' && from?.kind === 'instance' && from.instanceId === sourceSurface.id && !item.flowPlacement)
    throw new Error('请在正文中调整阅读顺序，或先转换为浮层。')
  if (item.flowPlacement?.paragraphAnchor) throw new Error('对象正在跟随段落，请先解除段落定位。')
  const destinationSurface = surface ?? componentContainerForInstance(project, parentId)
  if (sourceSurface?.id === destinationSurface?.id && !item.flowPlacement && surface?.kind !== 'flow')
    return courseObjectMoveEdits(project, id, dest, index)
  const root = document.querySelector<HTMLElement>(`.course-editor-frame[data-document-id="${CSS.escape(target.documentId)}"] [data-container-editor-frame]`)
  const box = root && objectBox(root, id)
  const matrix = box && componentClientMatrix(box)
  const to = root && childPlane(root, project, parentId, active)
  if (!matrix || !to || !box || box.dataset.componentPlacement === 'flow')
    throw new Error('请让对象和目标区域同时显示在画布中，再移动图层。')
  const area = parentId !== active && surface && objectBox(root, parentId)
  if (area) {
    const bounds = area.getBoundingClientRect(), source = box.getBoundingClientRect()
    if (source.right <= bounds.left || source.bottom <= bounds.top || source.left >= bounds.right || source.top >= bounds.bottom)
      throw new Error('请先把对象拖到目标区域上方，避免移入后被裁掉。')
  }
  const edits = courseObjectMoveEdits(project, id, dest, index, {
    from: composeMatrices(matrix, invertMatrix(item.frame.transform)), to,
  })
  if (surface?.kind === 'flow' || item.flowPlacement)
    edits.push({ type: 'instance.flowPlacement.set', instanceId: id,
      flowPlacement: surface?.kind === 'flow' ? { space: 'paper', plane: 'overlay' } : null })
  return edits
}
