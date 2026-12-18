import { isLinkableProgram } from '../../core/course/embeddedProgram'
import type { ComponentInstance, CourseProjectV10 } from '../../shared/contracts/component-platform'
import { useCourseEditorActions } from '../documents/CourseEditorActionsContext'

export function ProgramSourceHint({ project, instance }: {
  project?: CourseProjectV10
  instance?: ComponentInstance
}) {
  const originals = useCourseEditorActions()?.originals
  if (!project || !instance || !isLinkableProgram(project, instance)) return null
  const sourceId = instance.authoring?.programView?.assetId
  const scope = sourceId
    ? `网页原件 · ${Object.values(project.instances).filter(item => item.authoring?.programView?.assetId === sourceId).length} 处展示共用此原件。`
    : instance.authoring?.programLink ? '此网页已关联外部源码。' : '此网页有独立原件。'
  return <p>{scope}要改网页脚本里的点击行为，请查看
    {originals && window.desktopAPI?.documents?.inspectCourseSources
      ? <button type="button" className="secondary-button" onClick={() => originals.current?.()}>工程原件与关联</button>
      : '工具栏「…」→「工程原件与关联」'}。</p>
}
