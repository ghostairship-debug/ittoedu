import { componentSurface } from '../../shared/contracts/component-platform/project'
import { requestFlowBlockFocus } from '../document/flowWorkspaceRegistry'
import { capturedCourseViewIsCurrent } from '../documents/CourseV10DocumentBridge'
import { captureCourseInsertionTarget } from '../media/commitCourseMediaAuthoring'
import { useEditorStore } from '../store/editorStore'

/** Only enter the new text while it is still the active selection after insertion. */
export async function insertTextAndEdit(x?: number, y?: number) {
  const before = useEditorStore.getState(), target = captureCourseInsertionTarget(before.courseKernel)
  const surface = target.surfaceId && componentSurface(target.project, target.surfaceId)
  if (surface && surface.kind === 'slide') {
    if (before.slideContentEdit) {
      await before.synchronizeCourseDocument(target.documentId)
      if (!capturedCourseViewIsCurrent(before.courseKernel.readView(), target)) return
    }
    await before.insertEditableSlideText(x, y)
    return
  }
  const inserted = await before.addTextNode(x, y)
  await before.synchronizeCourseDocument(target.documentId)
  const after = useEditorStore.getState(), view = after.courseView
  if (view.activeDocumentId !== target.documentId || view.snapshot?.epoch !== target.epoch || view.surfaceId !== target.surfaceId) return
  const id = view.selectedInstanceId
  if (!id || target.instanceIds.includes(id) || (typeof inserted === 'string' && id !== inserted)) return
  const instance = view.project?.instances[id]
  const definition = instance && view.project?.definitions[instance.definitionId]
  if (definition?.implementation.kind !== 'builtin' || definition.implementation.key !== 'guoling.text') return
  if (surface && surface.kind === 'flow') {
    requestFlowBlockFocus({ documentId: target.documentId, surfaceId: surface.id, blockId: id, revision: view.project!.revision })
  } else after.beginTextEdit(id, 'canvas')
}
