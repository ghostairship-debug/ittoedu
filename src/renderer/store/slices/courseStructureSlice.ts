import { componentContainers, componentRootInstance, componentSurfaces } from '../../../shared/contracts/component-platform/project'
import type { EditorStoreKernel } from '../editorStoreKernel'
import type { ComponentEdit } from '../../../shared/contracts/component-platform/operations'
import type { CapturedComponentOperation } from '../../documents/CourseV10DocumentBridge'
import type { CourseEditorDropdownAction, CourseEditorPrimaryAction } from '../../course/courseEditorLayout'
import type { SlideCanvasSize } from '../../../shared/slideCanvas'
import { assertCourseSurfaceRemoval, createCourseSurface, duplicateCourseLocationEdits } from '../../../core/course/courseSurfaceStructure'
import { surfaceSettingsEdits } from '../../../core/course/courseSemanticEdits'

export type CourseStructureResult = { readonly ok: boolean; readonly reason?: string; readonly activatedLocationId?: string }
export type CourseStructurePorts = { readActiveLocationId(): string | null }
export { LAST_COURSE_PAGE_REASON, duplicateSurfaceEdits } from '../../../core/course/courseSurfaceStructure'

export function createCourseStructureSlice(kernel: EditorStoreKernel, ports: CourseStructurePorts) {
  const failure = (reason: string): CourseStructureResult => {
    kernel.setFeedback({ errorMessage: reason, statusMessage: null })
    return { ok: false, reason }
  }
  const commit = async (operation: ComponentEdit[] | CapturedComponentOperation, message: string, activatedLocationId?: string): Promise<CourseStructureResult> => {
    try {
      if (!Array.isArray(operation)) await kernel.editCaptured(operation)
      else if (operation.length) await kernel.edit(operation)
      kernel.setFeedback({ errorMessage: null, statusMessage: message })
      return { ok: true, activatedLocationId }
    } catch (error) {
      const reason = error instanceof Error ? error.message : '页面操作失败'
      return failure(reason)
    }
  }
  const captureCourseSurfaceDelete = (surfaceId: string): CapturedComponentOperation => {
    const target = kernel.captureTarget()
    assertCourseSurfaceRemoval(target.project, surfaceId)
    if (target.project.instances[surfaceId]?.container) return kernel.capture([{ type: 'surface.remove', surfaceId }], target)
    if (!componentRootInstance(target.project, surfaceId)) throw new Error('页面已经不存在')
    // The driver removes descendants and selects a surviving entry in the same history operation.
    return kernel.capture([{ type: 'instance.remove', instanceId: surfaceId }], target)
  }
  return {
    async addCourseContent(action: CourseEditorPrimaryAction | CourseEditorDropdownAction, options: { surfaceId?: string } = {}): Promise<CourseStructureResult> {
      const project = kernel.readDocument()
      const kind = action === 'flow-page' ? 'flow' : action === 'spatial-page' ? 'spatial' : 'slide'
      const surface = createCourseSurface(project, { kind, referenceSurfaceId: options.surfaceId })
      // The reference can be a standalone program. Count containers only up to
      // the desired root position, since surface.insert takes a container index.
      const reference = action === 'scene' && options.surfaceId ? project.rootIds.indexOf(options.surfaceId) : -1
      const next = reference < 0 ? project.rootIds.length : reference + 1
      const index = project.rootIds.slice(0, next).filter(id => project.instances[id].container).length
      const edits: ComponentEdit[] = [{ type: 'surface.insert', surface, index }]
      if (next < project.rootIds.length && !project.instances[project.rootIds[next]].container)
        edits.push({ type: 'instance.move', instanceId: surface.id, container: { kind: 'project' }, index: next })
      return commit(edits, '已新增页面', surface.id)
    },
    addScene(): Promise<CourseStructureResult> {
      const project = kernel.readDocument()
      const surface = componentContainers(project).find(value => value.id === ports.readActiveLocationId())
      return this.addCourseContent(surface?.kind === 'flow' ? 'flow-page' : surface?.kind === 'spatial' ? 'spatial-page' : 'scene', { surfaceId: surface?.id })
    },
    reorderCourseSurfaces(surfaceIds: string[]): Promise<CourseStructureResult> {
      const project = kernel.readDocument()
      // A container-only caller reorders just its slots. Both directory UIs supply the complete root order.
      const requested = new Set(surfaceIds)
      const expected = surfaceIds.length === project.rootIds.length ? project.rootIds : componentSurfaces(project).map(page => page.id)
      if (requested.size !== surfaceIds.length || expected.length !== surfaceIds.length || expected.some(id => !requested.has(id)))
        return Promise.resolve(failure('页面顺序已改变，请重新拖动'))
      let slot = 0
      const desired = project.rootIds.map(id => requested.has(id) ? surfaceIds[slot++] : id)
      const order = [...project.rootIds]
      const edits: ComponentEdit[] = []
      desired.forEach((id, index) => { const previous = order.indexOf(id); if (previous !== index) { edits.push({ type: 'instance.move', instanceId: id, container: { kind: 'project' }, index }); order.splice(previous, 1); order.splice(index, 0, id) } })
      return commit(edits, '已调整页面顺序')
    },
    captureCourseSurfaceDelete,
    async deleteCourseSurface(surfaceId: string, captured?: CapturedComponentOperation): Promise<CourseStructureResult> {
      try {
        const operation = captured ?? captureCourseSurfaceDelete(surfaceId)
        const program = operation.edits.some(edit => edit.type === 'instance.remove' && edit.instanceId === surfaceId)
        return commit(operation, program ? '已删除程序' : '已删除页面')
      } catch (error) { return failure(error instanceof Error ? error.message : '页面删除失败') }
    },
    deleteCourseLocation(surfaceId: string, captured?: CapturedComponentOperation): Promise<CourseStructureResult> { return this.deleteCourseSurface(surfaceId, captured) },
    async duplicateCourseLocation(surfaceId: string): Promise<CourseStructureResult> {
      try {
        const target = kernel.captureTarget(), copy = duplicateCourseLocationEdits(target.project, surfaceId)
        return await commit(kernel.capture(copy.edits, { ...target, activeStateId: null }, copy.readPaths), copy.surface ? '已复制页面' : '已复制程序', copy.surfaceId)
      } catch (error) { return failure(error instanceof Error ? error.message : '页面复制失败') }
    },
    renameCourseLocation(surfaceId: string, title: string): Promise<CourseStructureResult> { return this.renameCourseSurface(surfaceId, title) },
    renameCourseSurface(surfaceId: string, title: string): Promise<CourseStructureResult> {
      const project = kernel.readDocument(), root = componentRootInstance(project, surfaceId)
      if (root && !root.container) return commit([{ type: 'instance.patch', instanceId: surfaceId, patch: { name: title.trim() } }], '已重命名')
      if (!project.instances[surfaceId]?.container) return Promise.resolve(failure('页面已经不存在'))
      return commit(surfaceSettingsEdits(project, surfaceId, { title: title.trim() }), '已重命名')
    },
    resizeSlideCanvas(designSize: SlideCanvasSize): Promise<CourseStructureResult> {
      const edits: ComponentEdit[] = componentSurfaces(kernel.readDocument()).filter(surface => surface.kind === 'slide').map(surface => ({ type: 'surface.designSize.set', surfaceId: surface.id, designSize }))
      return commit(edits, '已修改画布尺寸')
    },
    resizeSlideSceneCanvas(surfaceId: string, _sceneId: string, designSize: SlideCanvasSize | null): Promise<CourseStructureResult> {
      return commit([{ type: 'surface.designSize.set', surfaceId, designSize }], designSize ? '已修改本页尺寸' : '已恢复默认尺寸')
    },
  }
}
