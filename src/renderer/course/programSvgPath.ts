import { componentDataEdits } from '../../core/course/componentDataEdits'
import { editProgramRecords, planProgramMemberEdit, programCanvasEntry } from '../../core/course/embeddedProgramFiles'
import { componentIsLocked, type ComponentInstance } from '../../shared/contracts/component-platform/project'
import type { ComponentAuthorSpot } from '../../shared/contracts/component-platform/runtime'
import type { SvgPathSource } from '../../shared/html/svgPathSource'
import { commitEmbeddedEdits } from '../composition/embeddedOffice'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { useEditorStore } from '../store/editorStore'

export function programPathHtml(instance?: ComponentInstance) {
  const data = instance?.data
  if (data && typeof data === 'object' && !Array.isArray(data) && typeof data.html === 'string') return data.html
}

export async function commitProgramPath(target: CapturedCourseTarget, spot: ComponentAuthorSpot,
  source: SvgPathSource, d: string, local: boolean) {
  const { instanceId, authorKey } = spot, instance = target.editingProject.instances[instanceId]
  const { courseKernel } = useEditorStore.getState()
  if (!instance || componentIsLocked(target.editingProject, instanceId) || programPathHtml(instance) !== source.html)
    throw new Error('路径所在的稿件已变化，请重新点选。')
  const next = source.change(d, local)
  const folder = instance.authoring?.programOriginal
  const plan = async () => {
    if (folder && !target.activeStateId) {
      const entry = programCanvasEntry(instance, target.resources.assets, 'materialize')
      if (entry?.text !== source.html || !window.desktopAPI?.embeddedProgram)
        throw new Error('无法在原文件中定位这条路径，已保留原稿。')
      return planProgramMemberEdit(target, instanceId, { [folder.entry]: next.html }, window.desktopAPI.embeddedProgram)
    }
    return { edits: componentDataEdits(target.project, { instanceId, surfaceId: target.surfaceId, stateId: target.activeStateId },
      { kind: 'fields', fields: [{ path: ['html'], value: next.html }] }), readPaths: [] }
  }
  const { edits, readPaths } = await plan()
  // An earlier move of an anonymous drawing is bound by d or href. Carry
  // that same record with the changed attribute in this undo operation.
  const record = authorKey && instance.authoring?.records?.[authorKey]
  if (record && authorKey && record.binding.path.at(-1)?.attributes?.[next.attribute]) {
    const path = record.binding.path.slice(), last = path.at(-1)!
    path[path.length - 1] = { ...last, attributes: { ...last.attributes, [next.attribute]: next.value,
      ...('anchor' in next && next.anchor && { 'data-cw-author-key': next.anchor }) } }
    editProgramRecords(edits, instance, records => {
      records[authorKey] = { ...record, binding: { ...record.binding, path } }
    })
  }
  await commitEmbeddedEdits(courseKernel, target, edits, readPaths)
}
