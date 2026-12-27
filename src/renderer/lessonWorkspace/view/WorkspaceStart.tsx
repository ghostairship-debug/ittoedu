import type { StudioSection } from '../../workbench/studio/studioSections'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'
import { WorkspaceEntries } from './OfficeCreateMenu'

/** Quick actions live in the same empty conversation as the composer. */
export function WorkspaceStart({ host, openStudio, revealFiles }: {
  host: LessonWorkspaceViewProps
  openStudio?(section: StudioSection): void
  revealFiles(): void
}) {
  return <section className="workspace-start" aria-label={host.tabs.tabs?.length ? '打开、新建或继续编辑' : '没有打开的文件'}>
    <WorkspaceEntries host={host} openStudio={openStudio} revealFiles={revealFiles} />
  </section>
}
