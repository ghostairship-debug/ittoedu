import {
  FileCode2, FileInput, FileText, Folder, FolderOpen, Layers, Paperclip, Plus,
  Presentation, Sparkles, Table2, Text,
} from 'lucide-react'
import { useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useDismissableDetails } from '../../ui/useDismissableDetails'
import { sections, type StudioSection } from '../../workbench/studio/studioSections'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'
import type { WorkbenchLayoutController } from './useWorkbenchLayoutPrefs'
import { useWorkbenchSurface } from './WorkbenchSurface'
import './workspaceStart.css'

const entries = [
  ['create', '自然语言创作', Sparkles],
  ['open', '打开作品', FolderOpen],
  ['import', '导入原件与资料', FileInput],
] as const

const officeFormats = [
  ['docx', 'Word 文档', FileText],
  ['xlsx', 'Excel 工作簿', Table2],
  ['pptx', 'PowerPoint 演示', Presentation],
] as const

const basename = (path: string) => path.replace(/[\\/]$/, '').split(/[\\/]/).at(-1) || path

function EntryPopover({ menu, reset, children }: {
  menu: RefObject<HTMLDetailsElement | null>
  reset(): void
  children: ReactNode
}) {
  useDismissableDetails(menu)
  return <details ref={menu} name="workspace-window-menu" className="lesson-new-tab lesson-workspace-more workspace-studio-menu">
    <summary aria-label="新建标签页" title="创作、打开作品或导入资料" onClick={reset}>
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
  const importFormats = useId()
  const [convertPpt, setConvertPpt] = useState(false)
  const menu = useRef<HTMLDetailsElement>(null)
  const [panel, setPanel] = useState<typeof entries[number][0] | null>(null)
  const [name, setName] = useState('')
  const filename = name.trim() || undefined
  const busy = state.busy || state.importingCourse
  const close = () => { if (menu.current) menu.current.open = false }
  const showDocument = () => {
    if (surface) surface.showDocument()
    else if (layout) { layout.setContentClosed(false); actions.setMobilePane('workbench') }
  }
  const create = (action: () => Promise<void | boolean>) => {
    close()
    void actions.run(async () => {
      if (await action() === false) return
      setName('')
      showDocument()
    })
  }
  const openFolder = (path?: string) => {
    close()
    void actions.run(() => actions.openWorkspace(path, false, revealFiles))
  }
  const selectTab = (id: string) => { close(); tabs.setActiveTab(id); showDocument() }
  const pickFile = () => {
    close()
    void actions.run(async () => {
      const path = await window.desktopAPI?.pickWorkspaceFile?.()
      if (!path) return
      const existing = tabs.tabs.find(tab => tab.path === path)
      if (existing) selectTab(existing.id)
      else await actions.openFile({ kind: 'file', name: basename(path), path })
    })
  }
  const openComposer = (materials: boolean) => {
    close()
    if (layout) {
      surface?.expand()
      actions.setMobilePane('chat')
    }
    requestAnimationFrame(() => {
      surface?.composerRef?.current?.focus()
      if (materials) surface?.addMaterialsRef?.current?.click()
    })
  }

  const content = <div className="workspace-entry">
    <div className="workspace-entry__choices" role="group" aria-label="作品入口">
      {entries.map(([id, label, Icon]) => <button key={id} type="button" aria-expanded={panel === id}
        onClick={() => {
          setPanel(panel === id ? null : id)
          if (!layout && id === 'create' && panel !== id) openComposer(false)
        }}>
        <Icon size={18} aria-hidden="true" />{label}
      </button>)}
    </div>
    {panel === 'create' && <div className="workspace-entry__panel">
      {layout && host.renderAssistant && <button type="button" className="workspace-entry__compose" onClick={() => openComposer(false)}>
        <Sparkles size={16} aria-hidden="true" />在对话中描述需求
      </button>}
      <div className="workspace-entry__group" role="group" aria-label="新建文件">
        <strong>从空白文件开始</strong>
        <button type="button" disabled={busy} onClick={() => create(actions.newCourse)}>
          <Layers size={16} aria-hidden="true" />新建 果铃工程
        </button>
        <label>文档名<input value={name} onChange={event => setName(event.target.value)} placeholder="未命名文档" /></label>
        <button type="button" disabled={busy} onClick={() => create(() => tabs.createMarkdown(filename))}>
          <FileText size={16} aria-hidden="true" />新建 MD 文档
        </button>
        <button type="button" disabled={busy} onClick={() => create(() => tabs.createText(filename))}>
          <Text size={16} aria-hidden="true" />新建 TXT 文档
        </button>
        <button type="button" disabled={busy} onClick={() => create(() => tabs.createHtml(filename))}>
          <FileCode2 size={16} aria-hidden="true" />新建 HTML 网页
        </button>
        {officeFormats.map(([format, title, Icon]) => <button key={format} type="button" disabled={busy}
          aria-label={`新建 ${title}（${format.toUpperCase()}）`} onClick={() => create(() => actions.createOffice(format, filename))}>
          <Icon size={16} aria-hidden="true" />{title}<small>{format.toUpperCase()}</small>
        </button>)}
      </div>
      {openStudio && <div className="workspace-entry__group" role="group" aria-label="可用创作工具">
        <strong>创作工具</strong>
        {sections.map(([id, label, Icon]) => <button key={id} type="button" onClick={() => { close(); openStudio(id) }}>
          <Icon size={16} aria-hidden="true" />{label}
        </button>)}
      </div>}
    </div>}
    {panel === 'open' && <div className="workspace-entry__panel">
      <div className="workspace-entry__group">
        {window.desktopAPI?.pickWorkspaceFile && <button type="button" disabled={busy} onClick={pickFile}>
          <FileText size={16} aria-hidden="true" />选择本地文件
        </button>}
        <button type="button" disabled={busy} onClick={() => openFolder()}><FolderOpen size={16} aria-hidden="true" />打开文件夹</button>
        {state.workspace && <button type="button" onClick={() => { close(); revealFiles() }}><Folder size={16} aria-hidden="true" />当前工作区</button>}
      </div>
      {tabs.tabs?.length > 0 && <div className="workspace-entry__group">
        <strong>已打开的作品</strong>
        {tabs.tabs.map(tab => <button key={tab.id} type="button" title={tab.path} onClick={() => selectTab(tab.id)}>
          <FileText size={16} aria-hidden="true" /><span>{tab.name}</span>
        </button>)}
      </div>}
      {!state.workspace && state.recent.length > 0 && <nav className="workspace-entry__group" aria-label="最近打开的文件夹">
        <strong>最近打开的文件夹</strong>
        {state.recent.slice(0, 3).map(path => <button key={path} type="button" disabled={busy} title={path} onClick={() => openFolder(path)}>
          <Folder size={16} aria-hidden="true" /><span>{basename(path)}</span>
        </button>)}
      </nav>}
    </div>}
    {panel === 'import' && <div className="workspace-entry__panel">
      <div className="workspace-entry__group">
        <button type="button" disabled={busy} aria-describedby={importFormats} onClick={() => create(() => actions.importGlx())}>
          <Layers size={16} aria-hidden="true" />从原件创建工程
        </button>
        <small id={importFormats}>PPTX、Word、Excel、HTML、MD、TXT、图片、音频和视频</small>
        <button type="button" disabled={busy} onClick={() => { close(); setConvertPpt(true) }}>
          <Layers size={16} aria-hidden="true" />从旧版 PPT 新建工程
        </button>
      </div>
      {host.renderAssistant && <div className="workspace-entry__group">
        <button type="button" onClick={() => openComposer(true)}><Paperclip size={16} aria-hidden="true" />添加对话资料</button>
      </div>}
    </div>}
  </div>

  return <>
    {layout ? <EntryPopover menu={menu} reset={() => setPanel(null)}>{content}</EntryPopover> : content}
    {convertPpt && <GlxPptImportDialog onClose={() => setConvertPpt(false)} onImport={async (name, bytes) => {
      if (await actions.importGlx({ name, bytes })) showDocument()
      setConvertPpt(false)
    }} />}
  </>
}
import { GlxPptImportDialog } from '../../glx/GlxPptImportDialog'
