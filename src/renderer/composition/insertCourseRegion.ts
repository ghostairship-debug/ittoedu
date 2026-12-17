import { createCourseSurface } from '../../core/course/courseSurfaceStructure'
import { courseInsertionFrame, hasExplicitCourseInsertionPosition, placeCourseInsertionFrames } from '../../core/course/courseInsertionGeometry'
import { surfaceDefinitionId } from '../../core/drivers/courseV10Operations'
import { componentContainerBuiltinKey, componentSurface, containerChildIds, createComponentContainerInstance } from '../../shared/contracts/component-platform/project'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import type { EditorStoreKernel } from '../store/editorStoreKernel'
import { commitCourseInsertion, insertionContainer, type CourseInsertionOptions } from '../media/commitCourseMediaAuthoring'

/** Keep explicit drops at the pointer. A menu insertion may use a smaller
 * local viewport before covering any of the existing author's objects. */
export function placeCourseRegion(target: CapturedCourseTarget, placement: CourseInsertionOptions, width: number, height: number) {
  const { project } = target
  const parent = insertionContainer(target, placement)
  const surface = target.surfaceId && componentSurface(project, target.surfaceId)
  const program = !surface && typeof document !== 'undefined' && target.documentId
    ? document.querySelector<HTMLElement>(`.course-editor-frame[data-document-id="${CSS.escape(target.documentId)}"] [data-program-viewport]`) : null
  const viewport = program?.clientWidth && program.clientHeight
    ? { width: program.clientWidth, height: program.clientHeight } : undefined
  const size = viewport ?? (surface && surface.designSize)
  const original = courseInsertionFrame(target, width, height, placement)
  if (hasExplicitCourseInsertionPosition(placement) || !size) return { frame: original }
  const children = containerChildIds(project, parent)
  const scale = Math.min(1, size.width / width, size.height / height)
  const local = (ratio: number, offset: number) => {
    const w = Math.round(width * ratio), h = Math.round(height * ratio)
    return courseInsertionFrame(target, w, h, {
      x: Math.max(0, Math.min(offset, size.width - w)), y: Math.max(0, Math.min(offset, size.height - h)),
    })
  }
  const preferred = !children.length && width > 480 ? original : local(scale, 32)
  const compact = Math.min(scale, 480 / width)
  for (const frame of [preferred, ...(compact < scale ? [local(compact, 32)] : [])]) {
    const result = placeCourseInsertionFrames(project, parent, [{ frame, automatic: true }], { viewport })
    if (!result.diagnostics.length) return { frame: result.frames[0]! }
  }
  // A full page is still editable. Expose the previous edge for reselection.
  const frame = local(compact, 32)
  const occupied = children.map(id => project.instances[id]?.frame?.transform)
  for (let i = 1; i <= occupied.length && occupied.some(t => t && t[4] === frame.transform[4] && t[5] === frame.transform[5]); i++) {
    frame.transform = local(compact, 32 + 28 * i).transform
  }
  return { frame, notice: '页面没有足够空位，新区域可能遮挡原内容。可拖动调整或在图层中选择。' }
}

/** A local reading or world region is one ordinary child of the current page. */
export async function insertCourseRegion(kernel: EditorStoreKernel, target: CapturedCourseTarget,
  kind: 'flow' | 'spatial', placement: CourseInsertionOptions) {
  const { project } = target
  const definitionId = surfaceDefinitionId(project, kind)
  const surface = createCourseSurface(project, { kind, title: kind === 'flow' ? '正文区' : '空间区' })
  const { frame, notice } = placeCourseRegion(target, placement, 420, 280)
  surface.designSize = { width: frame.width, height: frame.height }
  if (surface.flow) surface.flow.layout = { widthMode: 'fluid', readingWidth: frame.width, wideContentWidth: frame.width }
  surface.background = { mode: 'own', color: kind === 'flow' ? '#ffffff' : '#eef4f5' }
  const area = createComponentContainerInstance(surface, definitionId)
  area.frame = frame
  await commitCourseInsertion(kernel, target, {
    id: definitionId, role: 'mixed', implementation: { kind: 'builtin', key: componentContainerBuiltinKey(kind) },
  }, [area], placement)
  if (notice) kernel.setFeedback({ statusMessage: notice })
}
