import { ArrowUpRight, Clapperboard, PanelsTopLeft, FileText, FolderOpen, Folder, LayoutTemplate, Text, Workflow, type LucideIcon } from 'lucide-react'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'
import { CourseImportMenu } from '../../ui/CourseImportMenu'
import { OfficeCreateMenu } from './OfficeCreateMenu'
import './workspaceStart.css'

/** File creation and history still go through the current host and workspace. */
export function WorkspaceStart({ host, pickPptx, openStudio, revealFiles }: {
  host: LessonWorkspaceViewProps
  pickPptx(): void
  openStudio?(section?: 'board' | 'design' | 'storyboard'): void
  revealFiles(): void
}) {
  const { state, actions, tabs } = host
  const recent = state.recent.filter(path => path !== state.workspace).slice(0, 3)
  const start = (label: string, title: string, caption: string, Icon: LucideIcon, run: () => Promise<void>) => (
    <button type="button" aria-label={label} onClick={() => void actions.run(run)} disabled={state.busy}>
      <span className="start-action-icon"><Icon size={22} aria-hidden="true" /></span>
      <strong>{title}</strong>
      <small>{caption}</small>
      <ArrowUpRight className="start-action-arrow" size={16} aria-hidden="true" />
    </button>
  )
  const open = (path?: string) => {
    void actions.run(() => actions.openWorkspace(path, false, revealFiles))
  }
  return <section className="workspace-start" aria-label="没有打开的文件">
    <div className="workspace-start__body">
      <header>
        <h2>开始创作</h2>
        <p>新建作品，或打开文件夹继续编辑。</p>
        <div className="start-folio" aria-hidden="true"><i /><i /><i /></div>
      </header>
      <div className="workspace-start__create">
        {start('新建 果铃工程', '果铃工程', '演示、文稿与互动', LayoutTemplate, actions.newCourse)}
        {openStudio && <button type="button" aria-label="工作流画布" onClick={() => openStudio('board')}>
          <span className="start-action-icon"><Workflow size={22} aria-hidden="true" /></span>
          <strong>工作流画布</strong>
          <small>连接素材与创作步骤</small>
          <ArrowUpRight className="start-action-arrow" size={16} aria-hidden="true" />
        </button>}
        {openStudio && <>
          <button type="button" aria-label="设计画布" onClick={() => openStudio('design')}>
            <span className="start-action-icon"><PanelsTopLeft size={22} aria-hidden="true" /></span>
            <strong>设计画布</strong><small>图层、排版与合成</small>
            <ArrowUpRight className="start-action-arrow" size={16} aria-hidden="true" />
          </button>
          <button type="button" aria-label="分镜剪辑" onClick={() => openStudio('storyboard')}>
            <span className="start-action-icon"><Clapperboard size={22} aria-hidden="true" /></span>
            <strong>分镜剪辑</strong><small>图片、视频与字幕</small>
            <ArrowUpRight className="start-action-arrow" size={16} aria-hidden="true" />
          </button>
        </>}
        {start('新建 MD 文档', 'Markdown', '编写结构化文档', FileText, () => tabs.createMarkdown())}
        {start('新建 TXT 文档', '纯文本', '快速记录想法', Text, () => tabs.createText())}
      </div>
      <div className="workspace-start__files">
        <OfficeCreateMenu busy={state.busy} onCreate={format => void actions.run(async () => { await actions.createOffice(format) })} />
        <button type="button" onClick={() => open()} disabled={state.busy}><FolderOpen size={17} aria-hidden="true" />打开文件夹</button>
        <CourseImportMenu busy={state.busy} label="导入内容" onPptx={pickPptx}
          onFlow={host.onImportFlow ? () => host.onImportFlow?.() : undefined}
          onHtml={host.onImportHtml ? () => host.onImportHtml?.() : undefined} />
      </div>
      {recent.length > 0 && <nav className="workspace-start__recent" aria-label="最近打开的文件夹">
        <h3>最近打开</h3>
        {recent.map(path => <button key={path} type="button" disabled={state.busy} title={path} onClick={() => open(path)}>
          <Folder size={16} aria-hidden="true" />
          <span>{path.replace(/[\\/]$/, '').split(/[\\/]/).pop() || path}</span>
          <small>{path}</small>
        </button>)}
      </nav>}
    </div>
  </section>
}
