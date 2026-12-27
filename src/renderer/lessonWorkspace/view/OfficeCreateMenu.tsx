import {
  ChevronDown, Ellipsis, FileCode2, FileInput, FileText, Folder, FolderOpen, History,
  Layers, Plus, Presentation, Table2, Text,
} from 'lucide-react'
import { useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useDismissableDetails } from '../../ui/useDismissableDetails'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { selectWorkspaceTab, TabIcon, TabName } from './WorkspaceDocumentTabs'
import { distinguishTabNames, recentWorkspaceLabels } from './workspaceFileLabels'
import { WorkspaceEntryName } from './WorkspaceFileResults'
import { NewFileMark } from './NewFileMark'
import { sections, type StudioSection } from '../../workbench/studio/studioSections'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'
import type { WorkbenchLayoutController } from './useWorkbenchLayoutPrefs'
import { useWorkbenchSurface } from './WorkbenchSurface'
import './workspaceStart.css'

const officeFormats = [
  ['pptx', 'PowerPoint 演示', 'PPT 演示', Presentation],
  ['docx', 'Word 文档', 'Word 文档', FileText],
  ['xlsx', 'Excel 工作簿', 'Excel 表格', Table2],
] as const

const basename = (path: string) => path.replace(/[\\/]$/, '').split(/[\\/]/).at(-1) || path

function EntryPopover({ menu, reset, children }: {
  menu: RefObject<HTMLDetailsElement | null>
  reset(): void
  children: ReactNode
}) {
  useDismissableDetails(menu)
  return <details ref={menu} name="workspace-window-menu" className="lesson-new-tab lesson-workspace-more workspace-studio-menu">
    <summary aria-label="新建标签页" title="新建、打开文件或使用创作工具" onClick={reset}>
      <Plus size={19} aria-hidden="true" />
    </summary>
    <div className="lesson-new-tab-popover">{children}</div>
  </details>
}

export function WorkspaceCreateMenu({ props, layout }: {
  props: LessonWorkspaceViewProps
  layout: WorkbenchLayoutController
}) {
  const surface = useWorkbenchSurface()
  return <WorkspaceEntries host={props} layout={layout}
    openStudio={window.desktopAPI?.execution ? surface?.openStudio : undefined}
    revealFiles={() => { layout.setExplorerOpen(true); props.actions.setMobilePane('navigation') }} />
}

/** The welcome screen and the window menu share the same choices and owners. */
export function WorkspaceEntries({ host, layout, openStudio, revealFiles }: {
  host: LessonWorkspaceViewProps
  layout?: WorkbenchLayoutController
  openStudio?(section: StudioSection): void
  revealFiles(): void
}) {
  const { state, actions, tabs } = host
  const surface = useWorkbenchSurface()
  const id = useId()
  const menu = useRef<HTMLDetailsElement>(null)
  const [more, setMore] = useState<'files' | 'tools' | null>(null)
  const [name, setName] = useState('')
  const filename = name.trim() || undefined
  const busy = state.busy || state.importingCourse
  const close = () => { if (menu.current) menu.current.open = false }
  const entry = useRef<HTMLDivElement>(null)
  const returnAfterCancel = () => {
    const target = menu.current?.querySelector('summary') ?? surface?.composerRef?.current
    requestAnimationFrame(() => {
      if (!entry.current || !target?.isConnected || target.closest('[hidden],[inert]')) return
      if (document.activeElement === document.body || entry.current.contains(document.activeElement)) target.focus()
    })
  }
  const showDocument = () => {
    if (surface) surface.showDocument()
    else if (layout) { layout.setContentClosed(false); actions.setMobilePane('workbench') }
  }
  const create = (action: () => Promise<void | boolean>) => {
    close()
    void actions.run(async () => {
      if (await action() === false) { returnAfterCancel(); return }
      setName('')
      showDocument()
    })
  }
  const openFolder = (path?: string) => {
    close()
    if (path) { void actions.run(() => actions.openWorkspace(path, false, revealFiles)); return }
    void actions.run(async () => {
      let opened = false
      await actions.openWorkspace(undefined, false, () => { opened = true; revealFiles() })
      if (!opened) returnAfterCancel()
    })
  }
  const selectTab = (id: string) => {
    close()
    selectWorkspaceTab(menu.current, () => { tabs.setActiveTab(id); showDocument() })
  }
  const pickFile = () => {
    close()
    void actions.run(async () => {
      const path = await window.desktopAPI?.pickWorkspaceFile?.()
      if (!path) { returnAfterCancel(); return }
      const existing = tabs.tabs.find(tab => sameWorkspacePath(tab.path, path))
      if (existing) selectTab(existing.id)
      else await actions.openFile({ kind: 'file', name: basename(path), path })
    })
  }
  const tool = (section: StudioSection) => {
    const item = sections.find(([key]) => key === section)!
    const [key, label, Icon] = item
    return <button key={key} type="button" onClick={() => { close(); openStudio?.(key) }}>
      <Icon size={17} aria-hidden="true" />{label}
    </button>
  }

  const labels = distinguishTabNames(tabs.tabs ?? [])
  const workspaces = recentWorkspaceLabels(state.workspace ? [state.workspace] : state.recent.slice(0, 3))
  const directProjects = !!(window.desktopAPI?.glx && surface?.recentProjectsRef)
  const content = <div className="workspace-entry" ref={entry}>
    <div className="workspace-entry__open" role="group" aria-label="打开与导入">
      {window.desktopAPI?.pickWorkspaceFile && <button type="button" disabled={busy} onClick={pickFile} aria-label="打开文件" title="直接打开文件进行查看或编辑">
        <FileText size={19} aria-hidden="true" /><span>打开文件<small>直接查看或编辑原件</small></span>
      </button>}
      <button type="button" aria-label="打开文件夹" disabled={busy} onClick={() => openFolder()} title="将文件夹用作工作空间">
        <FolderOpen size={19} aria-hidden="true" /><span>打开文件夹<small>管理一组文件</small></span>
      </button>
      <button type="button" aria-label="用已有文件新建果铃工程" disabled={busy} title="将 PPT、Word、Excel、网页、文本、图片或音视频放进新工程，保留原文件"
        onClick={() => create(() => actions.importGlx())}>
        <FileInput size={19} aria-hidden="true" /><span>用文件新建工程<small>保留原文件</small></span>
      </button>
      {directProjects && <button type="button" aria-label="查看最近工程" disabled={busy}
        onClick={() => { close(); surface.recentProjectsRef?.current?.() }} title="查看或查找最近使用的果铃工程">
        <History size={19} aria-hidden="true" /><span>最近工程<small>按名称或路径查找</small></span>
      </button>}
    </div>
    {(state.workspace || tabs.tabs?.length > 0 || state.recent.length > 0) && <nav className="workspace-entry__recent" aria-label="继续编辑">
      <strong>继续编辑</strong>
      <div className="workspace-entry__items">
        {tabs.tabs?.map((tab, index) => <button key={tab.id} type="button" title={tab.path || tab.name}
          aria-label={`切换到 ${labels[index]}${tab.dirty ? ' 未保存' : ''}`} onClick={() => selectTab(tab.id)}>
          <TabIcon tab={tab} />
          {labels[index] !== tab.name ? <TabName name={tab.name} label={labels[index]!} /> : <span className="workspace-entry__identity">
            <WorkspaceEntryName name={tab.name} folder={false} />
            <small>{tab.path ? tab.path.replace(/[\\/][^\\/]+$/, '') : '尚未保存到文件'}</small>
          </span>}
          {tab.dirty && <i aria-label="未保存" title="未保存" />}
        </button>)}
        {workspaces.map(({ path, name, label }) => <button key={path} type="button"
          title={path} aria-label={state.workspace ? '当前工作区' : '打开工作空间 ' + path} disabled={busy}
          onClick={() => { if (state.workspace) { close(); revealFiles() } else openFolder(path) }}>
          <Folder size={17} aria-hidden="true" />
          {label !== name ? <TabName name={name} label={label} /> : <span className="workspace-entry__identity">
            <WorkspaceEntryName name={name} folder />
            <small>{state.workspace ? '当前工作区' : path.replace(/[\\/][^\\/]+$/, '')}</small>
          </span>}
        </button>)}
      </div>
    </nav>}
    <div className="workspace-entry__new" role="group" aria-label="新建文件">
      <div className="workspace-entry__heading">
        <strong>新建空白文件</strong>
        <label>文档名<input value={name} onChange={event => setName(event.target.value)} placeholder="可选" /></label>
      </div>
      <div className="workspace-entry__formats">
        <button type="button" aria-label="新建 果铃工程" disabled={busy} onClick={() => create(() => actions.newCourse(filename))}>
          {layout ? <Layers size={21} aria-hidden="true" /> : <NewFileMark format="glx" />}果铃工程
        </button>
        {officeFormats.map(([format, title, label, Icon]) => <button key={format} type="button" disabled={busy}
          aria-label={`新建 ${title}（${format.toUpperCase()}）`} onClick={() => create(() => actions.createOffice(format, filename))}>
          {layout ? <Icon size={21} data-format={format} aria-hidden="true" /> : <NewFileMark format={format} />}{label}
        </button>)}
        <button type="button" disabled={busy} aria-label="新建 HTML 网页" onClick={() => create(() => tabs.createHtml(filename))}>
          {layout ? <FileCode2 size={21} data-format="html" aria-hidden="true" /> : <NewFileMark format="html" />}网页
        </button>
        <button type="button" aria-label="更多格式" aria-expanded={more === 'files'} aria-controls={id + '-files'}
          onClick={() => setMore(more === 'files' ? null : 'files')}>
          <span className="workspace-entry__more"><Ellipsis size={22} aria-hidden="true" /></span>更多
        </button>
      </div>
      {more === 'files' && <div className="workspace-entry__row" id={id + '-files'}>
        <button type="button" aria-label="新建 MD 文档" disabled={busy} onClick={() => create(() => tabs.createMarkdown(filename))}>
          <FileText size={17} aria-hidden="true" />Markdown 文档
        </button>
        <button type="button" aria-label="新建 TXT 文档" disabled={busy} onClick={() => create(() => tabs.createText(filename))}>
          <Text size={17} aria-hidden="true" />纯文本
        </button>
      </div>}
    </div>
    {openStudio && <div className="workspace-entry__tools" role="group" aria-label="可用创作工具">
      <strong>创作工具</strong>
      <div className="workspace-entry__row">
        {tool('design')}{tool('storyboard')}{tool('board')}
        <button type="button" aria-label="更多工具" aria-expanded={more === 'tools'} aria-controls={id + '-tools'}
          onClick={() => setMore(more === 'tools' ? null : 'tools')}>更多<ChevronDown size={15} aria-hidden="true" /></button>
      </div>
      {more === 'tools' && <div className="workspace-entry__row" id={id + '-tools'}>
        {tool('schedule')}{tool('library')}
      </div>}
    </div>}
  </div>

  return layout ? <EntryPopover menu={menu} reset={() => setMore(null)}>{content}</EntryPopover> : content
}
