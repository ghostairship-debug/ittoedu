import { useWorkbenchSurface } from './WorkbenchSurface'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'

export function WorkspaceSessionHost({ props }: { props: LessonWorkspaceViewProps }) {
  const { state, tabs } = props
  const surface = useWorkbenchSurface()
  const visible = !surface || surface.mode === 'document'
  return <main className="lesson-workspace-chat" aria-label="果铃AI">
    {props.renderAssistant
      ? props.renderAssistant(state.workspace, visible ? tabs.activeDocumentTarget() : undefined, visible && tabs.isCourseActive, tabs.drainAll, state.lesson)
      : <><p role="alert">创作助手服务不可用，请重新打开应用。</p>{surface?.mode === 'home' && surface.welcomeActions}</>}
  </main>
}
