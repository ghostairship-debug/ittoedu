import { Clapperboard, FileCode2, FileText, FolderOpen, Folder, LayoutTemplate, PanelsTopLeft, Text, Workflow } from 'lucide-react'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'
import { CourseImportMenu } from '../../ui/CourseImportMenu'
import { OfficeCreateMenu } from './OfficeCreateMenu'
import { FitRow } from '../../ui/FitRow'
import './workspaceStart.css'

/** Quick actions live in the same empty conversation as the composer. */
export function WorkspaceStart({ host, pickPptx, openStudio, revealFiles }: {
  host: LessonWorkspaceViewProps
  pickPptx(): void
  openStudio?(section: 'board' | 'design' | 'storyboard'): void
  revealFiles(): void
}) {
  const { state, actions, tabs } = host
  const recent = !state.workspace ? state.recent.slice(0, 2) : []
  const open = (path?: string) => void actions.run(() => actions.openWorkspace(path, false, revealFiles))
  return <section className="workspace-start" aria-label="没有打开的文件">
    <FitRow className="workspace-start__create">
      <button type="button" disabled={state.busy} onClick={() => open()}><FolderOpen size={16}/>打开文件夹</button>
      <button type="button" aria-label="新建 果铃工程" disabled={state.busy} onClick={() => void actions.run(actions.newCourse)}><LayoutTemplate size={16}/>果铃工程</button>
      {openStudio && <>
        <button type="button" onClick={() => openStudio('design')}><PanelsTopLeft size={16}/>设计画布</button>
        <button type="button" onClick={() => openStudio('storyboard')}><Clapperboard size={16}/>分镜剪辑</button>
        <button type="button" onClick={() => openStudio('board')}><Workflow size={16}/>工作流画布</button>
      </>}
    </FitRow>
    <div className="workspace-start__files">
      <OfficeCreateMenu busy={state.busy} onCreate={format => void actions.run(async () => { await actions.createOffice(format) })} />
      <button type="button" aria-label="新建 MD 文档" onClick={() => void actions.run(() => tabs.createMarkdown())} disabled={state.busy}><FileText size={15}/>Markdown</button>
      <button type="button" aria-label="新建 TXT 文档" onClick={() => void actions.run(() => tabs.createText())} disabled={state.busy}><Text size={15}/>纯文本</button>
      <button type="button" aria-label="新建 HTML 网页" onClick={() => void actions.run(() => tabs.createHtml())} disabled={state.busy}><FileCode2 size={15}/>HTML 网页</button>
      <CourseImportMenu busy={state.busy} label="导入内容" onPptx={pickPptx}
        onFlow={host.onImportFlow ? () => host.onImportFlow?.() : undefined}
        onHtml={host.onImportHtml ? () => host.onImportHtml?.() : undefined} />
    </div>
    {recent.length > 0 && <nav className="workspace-start__recent" aria-label="最近打开的文件夹">
      {recent.map(path => <button key={path} type="button" disabled={state.busy} title={path} onClick={() => open(path)}>
        <Folder size={14} aria-hidden="true" /><span>{path.replace(/[\\/]$/, '').split(/[\\/]/).at(-1) || path}</span>
      </button>)}
    </nav>}
  </section>
}
