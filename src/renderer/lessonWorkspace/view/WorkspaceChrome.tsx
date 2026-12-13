import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Folder, FolderOpen, FolderPlus, FolderTree, MessageSquare, MessagesSquare, PanelLeft, PanelsTopLeft, Search } from 'lucide-react'
import { AppearancePicker } from './AppearancePicker'
import { WorkspaceCreateMenu } from './OfficeCreateMenu'
import { TabIcon, WorkspaceDocumentTabs, distinguishTabNames } from './WorkspaceDocumentTabs'
import { useWorkbenchSurface } from './WorkbenchSurface'
import { sections } from '../../workbench/studio/studioSections'
import { NutChimeMark } from '../../ui/NutChimeMark'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'
import type { WorkbenchLayoutController } from './useWorkbenchLayoutPrefs'
import { REVEAL_IN_EXPLORER_EVENT } from '../../workbench/revealInExplorer'
import { useDismissableDetails } from '../../ui/useDismissableDetails'
import { APP_NAME } from '../../../shared/constants'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import '../../ui/workbenchChrome.css'

const basename = (path: string) => path.replace(/[\\/]$/, '').split(/[\\/]/).pop() || path
const join = (directory: string, name: string) => `${directory.replace(/[\\/]$/, '')}/${name}`


function WorkspaceSwitcher({ props }: {
  props: LessonWorkspaceViewProps
}) {
  const { state, actions } = props
  const switcherMenu = useRef<HTMLDetailsElement>(null)
  useDismissableDetails(switcherMenu)
  const close = () => { if (switcherMenu.current) switcherMenu.current.open = false }
  return <details ref={switcherMenu} name="workspace-window-menu" className="lesson-workspace-switcher lesson-workspace-more"
    onKeyDown={event => { if (event.key === 'Escape') switcherMenu.current?.querySelector('summary')?.focus() }}>
    <summary aria-label="切换工作空间" title={state.workspace ?? '选择工作空间'}>
      <Folder className="workspace-switcher-icon" size={16} aria-hidden="true" />
      <strong className="workspace-switcher-name">{state.workspace ? basename(state.workspace) : '选择工作空间'}</strong>
      <ChevronDown size={14} aria-hidden="true" />
    </summary>
    <div className="lesson-workspace-switcher-popover">
      <p className="lesson-eyebrow">工作空间</p>
      <div className="lesson-workspace-switcher-recent" role="group" aria-label="最近使用的工作空间">
        {state.recent.map(directory => {
          const selected = sameWorkspacePath(directory, state.workspace)
          return <div className="lesson-workspace-switcher-row" key={directory}>
            <button type="button" className="lesson-workspace-switcher-select" title={directory} aria-pressed={selected}
              onClick={() => {
                close()
                if (selected) return
                void actions.run(() => actions.openWorkspace(directory))
              }}>
              <strong>{basename(directory)}</strong>
              <small>{directory}</small>
            </button>
            <button type="button" className="lesson-workspace-switcher-remove"
              aria-label={`删除工作空间 ${basename(directory)}`} title="从列表删除，保留本地文件夹"
              disabled={state.busy} onClick={() => {
                switcherMenu.current?.querySelector('summary')?.focus()
                void actions.run(() => actions.removeWorkspace(directory))
              }}>删除</button>
          </div>
        })}
      </div>
      <div className="lesson-workspace-switcher-actions">
        <button type="button" onClick={() => {
          close()
          void actions.run(() => actions.openWorkspace())
        }}><FolderOpen size={15} aria-hidden="true" />选择其他工作空间文件夹…</button>
        <button type="button" onClick={() => {
          close()
          void actions.run(() => actions.openWorkspace(undefined, true))
        }}><FolderPlus size={15} aria-hidden="true" />新建工作空间</button>
      </div>
    </div>
  </details>
}

function WorkspaceSearch({ props, layout }: { props: LessonWorkspaceViewProps; layout: WorkbenchLayoutController }) {
  const surface = useWorkbenchSurface()
  const menu = useRef<HTMLDetailsElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  useDismissableDetails(menu)
  useEffect(() => {
    const search = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
        !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k' || !menu.current) return
      if (document.querySelector('[aria-modal=true]:not([hidden])')) return
      event.preventDefault()
      menu.current.open = true
      input.current?.select()
    }
    window.addEventListener('keydown', search)
    return () => window.removeEventListener('keydown', search)
  }, [])
  const { tabs, actions } = props
  const term = query.trim().toLocaleLowerCase()
  const labels = open ? distinguishTabNames(tabs.tabs) : []
  const commands = [
    { label: '资源管理器', Icon: FolderTree, run: () => layout.setExplorerOpen(true) },
    { label: '会话列表', Icon: MessagesSquare, run: () => layout.setConversationsOpen(true) },
    { label: '打开工作空间文件夹', Icon: FolderOpen, run: () => void actions.run(() => actions.openWorkspace()) },
    { label: '新建工作空间', Icon: FolderPlus, run: () => void actions.run(() => actions.openWorkspace(undefined, true)) },
    { label: '恢复默认布局', Icon: PanelsTopLeft, run: () => layout.resetLayout() },
  ]
  if (surface) commands.unshift({ label: '返回果铃对话', Icon: MessageSquare, run: surface.showChat })
  if (surface && window.desktopAPI?.execution) commands.push(...sections.map(([id, label, Icon]) => ({
    label: id === 'design' && surface.studioTitle ? `${label} · ${surface.studioTitle}` : label,
    Icon, run: () => surface.openStudio(id),
  })))
  const matches = commands.filter(command => command.label.toLocaleLowerCase().includes(term))
  const results = labels.flatMap((label, index) => {
    const tab = tabs.tabs[index]!
    return [label, tab.path].some(value => value.toLocaleLowerCase().includes(term)) ? [{ label, tab }] : []
  })
  const choose = (action: () => void) => {
    if (menu.current) menu.current.open = false
    action()
  }
  return <details ref={menu} name="workspace-window-menu" className="lesson-workspace-more workspace-quick-search"
    onToggle={event => {
      setOpen(event.currentTarget.open)
      if (event.currentTarget.open) input.current?.focus()
      else setQuery('')
    }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Escape') menu.current?.querySelector('summary')?.focus()
      if (!event.currentTarget.open) return
      if (event.key === 'Enter' && event.target === input.current) {
        event.preventDefault()
        event.currentTarget.querySelector<HTMLButtonElement>('button')?.click()
      }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      event.preventDefault()
      const choices = [...event.currentTarget.querySelectorAll<HTMLElement>('input,button')]
      const index = choices.indexOf(event.target as HTMLElement)
      choices[(index + (event.key === 'ArrowUp' ? -1 : 1) + choices.length) % choices.length]?.focus()
    }}>
    <summary aria-label="搜索已打开的文件和命令" title="搜索已打开的文件和命令 (Ctrl+K)" aria-keyshortcuts="Control+k Meta+k">
      <Search size={16} aria-hidden="true" /><kbd>Ctrl K</kbd>
    </summary>
    <div className="workspace-quick-search__panel">
      <input ref={input} type="search" placeholder="输入文件名、路径或命令" aria-label="搜索文件名、路径或命令"
        autoComplete="off" value={query} onChange={event => setQuery(event.target.value)} />
      {open && <>
        {!results.length && !matches.length && <p role="status">没有匹配的文件或命令</p>}
        {results.length > 0 && <p>打开的文件</p>}
        {results.map(({ label, tab }) => <button key={tab.id} type="button" title={tab.path || label}
          onClick={() => choose(() => {
            tabs.setActiveTab(tab.id)
            if (surface) surface.showDocument()
            else { layout.setContentClosed(false); actions.setMobilePane('workbench') }
          })}><TabIcon tab={tab} /><span>{label}</span></button>)}
        {matches.length > 0 && <p>命令</p>}
        {matches.map(({ label, Icon, run }) => <button key={label} type="button" onClick={() => choose(run)}>
          <Icon size={16} aria-hidden="true" /><span>{label}</span>
        </button>)}
      </>}
    </div>
  </details>
}

export function WorkspaceChrome({ props, layout, pickPptx }: {
 props: LessonWorkspaceViewProps; layout: WorkbenchLayoutController; pickPptx?(): void
}) {
 const { state, actions } = props;
 const surface = useWorkbenchSurface()
 const [layoutMenuOpen, setLayoutMenuOpen] = useState(false)
 const layoutMenu = useRef<HTMLDetailsElement>(null)
 useDismissableDetails(layoutMenu)
 const contentOpen = surface ? surface.mode !== 'home' : !layout.prefs.contentClosed
 const hasContent = !surface || surface.hasDocument || surface.section !== null
 const explorerVisible = !layout.prefs.navCollapsed && layout.prefs.explorerOpen
 const conversationsVisible = !layout.prefs.navCollapsed && layout.prefs.conversationsOpen
 const assistantVisible = !layout.prefs.chatClosed;
 const toggleExplorer = () => layout.setExplorerOpen(!explorerVisible)
 const toggleConversations = () => layout.setConversationsOpen(!conversationsVisible)
 const toggleAssistant = () => layout.toggleChatClosed();
 const { setExplorerOpen } = layout;
 useEffect(() => {
  // Locating a file shows the explorer first; the explorer reveals the file once it is mounted.
  const show = () => setExplorerOpen(true)
  window.addEventListener(REVEAL_IN_EXPLORER_EVENT, show);
  return () => window.removeEventListener(REVEAL_IN_EXPLORER_EVENT, show);
 }, [setExplorerOpen]);
 return <>
      <header className="lesson-workspace-toolbar" aria-label="工作台工具栏">
        <div className="workspace-window-tools">
          <div className="workspace-window-start">
            <div className="toolbar__brand" aria-label="果铃" title={APP_NAME}>
              <span className="toolbar__brand-mark"><NutChimeMark size={25} /></span>
              <strong>果铃</strong>
            </div>
            <WorkspaceSwitcher props={props} />
            <button type="button" className="workspace-nav-toggle"
              aria-label="侧边栏" title={layout.prefs.navCollapsed ? '展开侧边栏' : '收起侧边栏'}
              aria-pressed={!layout.prefs.navCollapsed} onClick={layout.toggleNav}>
              <PanelLeft size={17} aria-hidden="true" />
            </button>
          </div>
          {props.tabs && <WorkspaceDocumentTabs props={props} layout={layout} />}
          <WorkspaceCreateMenu props={props} layout={layout} pickPptx={pickPptx} />
          <div className="lesson-workspace-toolbar-actions">
            {props.toolbarExtras}
            <WorkspaceSearch props={props} layout={layout} />
            <details
              ref={layoutMenu}
              name="workspace-window-menu"
              className="lesson-workspace-more lesson-layout-menu"
              open={layoutMenuOpen}
              onToggle={(event) =>
                setLayoutMenuOpen(
                  (event.currentTarget as HTMLDetailsElement).open,
                )
              }
            >
              <summary aria-label="布局" title="按你的习惯安排工作区">
                <PanelsTopLeft size={17} aria-hidden="true" /><span>布局</span>
              </summary>
              <div className="lesson-layout-popover">
                <AppearancePicker />
                <div className="lesson-layout-presets" role="group" aria-label="常用布局">
                  <button type="button" aria-pressed={!layout.prefs.navCollapsed && !layout.prefs.contentClosed && !layout.prefs.chatClosed && layout.prefs.assistantDock === 'bottom' && layout.prefs.explorerOpen && layout.prefs.conversationsOpen && !surface?.inspectorVisible} onClick={() => { layout.applyPreset('standard'); setLayoutMenuOpen(false) }}><LayoutPresetPreview preset="standard" /><span>标准工作台</span></button>
                  <button type="button" aria-pressed={layout.prefs.navCollapsed && !layout.prefs.contentClosed && layout.prefs.chatClosed} onClick={() => { layout.applyPreset('content'); setLayoutMenuOpen(false) }}><LayoutPresetPreview preset="content" /><span>专注内容</span></button>
                  <button type="button" aria-pressed={layout.prefs.navCollapsed && !layout.prefs.contentClosed && !layout.prefs.chatClosed && layout.prefs.assistantDock === 'right'} onClick={() => { layout.applyPreset('content-ai'); setLayoutMenuOpen(false) }}><LayoutPresetPreview preset="content-ai" /><span>内容＋果铃AI</span></button>
                </div>
                <button type="button" onClick={() => { toggleExplorer(); setLayoutMenuOpen(false) }}>
                  {explorerVisible ? "收起" : "展开"}资源管理器
                </button>
                <button type="button" onClick={() => { toggleConversations(); setLayoutMenuOpen(false) }}>
                  {conversationsVisible ? "收起" : "展开"}会话列表
                </button>
                {contentOpen && <button type="button" onClick={() => { toggleAssistant(); setLayoutMenuOpen(false) }}>
                  {assistantVisible ? "收起" : "展开"}果铃AI
                </button>}
                {hasContent && <button
                  type="button"
                  onClick={() => { if (surface && contentOpen) surface.showChat(); else layout.toggleContentClosed(); setLayoutMenuOpen(false) }}
                >
                  {contentOpen ? "收起" : "展开"}内容区
                </button>}
                <button type="button" onClick={() => { layout.resetLayout(); setLayoutMenuOpen(false) }}>
                  恢复默认布局
                </button>
              </div>
            </details>
          </div>
        </div>
      </header>
      {state.creating && (
        <div
          className="lesson-modal-backdrop"
          role="presentation"
          onClick={() => actions.setCreating(false)}
        >
          <form
            className="lesson-modal lesson-create-form"
            role="dialog"
            aria-modal="true"
            aria-label="新建 果铃工程"
            onClick={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault();
              void actions.run(actions.createLesson);
            }}
          >
            <h3>新建 果铃工程</h3>
            <label>
              名称
              <input
                value={state.name}
                onChange={(event) => actions.setName(event.target.value)}
                required
                autoFocus
              />
            </label>
            <p
              title={
                state.selectedDirectory
                  ? join(
                      state.selectedDirectory,
                      state.name.trim() || "名称",
                    )
                  : undefined
              }
            >
              将创建：
              {state.selectedDirectory &&
                join(state.selectedDirectory, state.name.trim() || "名称")}
            </p>
            <div className="lesson-modal-actions">
              <button
                type="submit"
                className="lesson-primary-action"
                disabled={state.busy || !state.name.trim()}
              >
                创建
              </button>
              <button
                type="button"
                onClick={() => actions.setCreating(false)}
              >
                取消
              </button>
            </div>
          </form>
        </div>
      )}
</>;
}

/** Diagrams describe the existing presets; visibility remains owned by the layout controller. */
function LayoutPresetPreview({ preset }: { preset: 'standard' | 'content' | 'content-ai' }) {
  return <svg className="lesson-layout-preview" viewBox="0 0 64 42" aria-hidden="true" focusable="false">
    <rect x="1" y="1" width="62" height="40" rx="4" fill="none" stroke="currentColor" strokeWidth="1.5" />
    <path d="M2 8h60" fill="none" stroke="currentColor" opacity=".6" />
    <path d="M5 5h8m3 0h4" fill="none" stroke="currentColor" strokeLinecap="round" />
    {preset === 'standard' ? <>
      <rect x="3" y="10" width="13" height="29" rx="1" fill="currentColor" opacity=".16" />
      <path d="M3 24h13M18 9v31" fill="none" stroke="currentColor" opacity=".5" />
      <rect x="26" y="30" width="28" height="6" rx="2" fill="currentColor" opacity=".3" />
      <rect x="22" y="13" width="36" height="14" rx="1" fill="currentColor" opacity=".08" />
    </> : <>
      <rect x="6" y="12" width={preset === 'content' ? 52 : 36} height="25" rx="2" fill="currentColor" opacity=".08" />
      {preset === 'content-ai' && <><path d="M46 9v31" fill="none" stroke="currentColor" opacity=".5" /><rect x="48" y="10" width="13" height="29" rx="1" fill="currentColor" opacity=".22" /></>}
    </>}
  </svg>
}
