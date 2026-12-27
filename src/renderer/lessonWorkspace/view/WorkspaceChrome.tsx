import { useEffect, useImperativeHandle, useRef, useState, type RefObject } from 'react'
import { ChevronDown, Folder, FolderOpen, FolderPlus, FolderTree, MessageSquare, MessagesSquare, Minimize2, PanelLeft, PanelsTopLeft, Save, SaveAll, Search } from 'lucide-react'
import { AppearancePicker } from './AppearancePicker'
import { WorkspaceCreateMenu } from './OfficeCreateMenu'
import { TabIcon, TabName, WorkspaceDocumentTabs, selectWorkspaceTab } from './WorkspaceDocumentTabs'
import { distinguishTabNames, recentWorkspaceLabels } from './workspaceFileLabels'
import { useWorkbenchSurface } from './WorkbenchSurface'
import { sections } from '../../workbench/studio/studioSections'
import { NutChimeMark } from '../../ui/NutChimeMark'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'
import type { LayoutPreset, WorkbenchLayoutController } from './useWorkbenchLayoutPrefs'
import { dispatchRevealInExplorer, REVEAL_IN_EXPLORER_EVENT } from '../../workbench/revealInExplorer'
import { useDismissableDetails } from '../../ui/useDismissableDetails'
import { APP_NAME } from '../../../shared/constants'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import type { RecentProjectEntry } from '../../../shared/ipcTypes'
import { DismissibleError } from '../../ui/DismissibleError'
import '../../ui/workbenchChrome.css'
import './workspaceSwitcher.css'

const basename = (path: string) => path.replace(/[\\/]$/, '').split(/[\\/]/).pop() || path
const join = (directory: string, name: string) => `${directory.replace(/[\\/]$/, '')}/${name}`


function WorkspaceSwitcher({ props }: {
  props: LessonWorkspaceViewProps
}) {
  const { state, actions } = props
  const surface = useWorkbenchSurface()
  const switcherMenu = useRef<HTMLDetailsElement>(null)
  const projectOrigin = useRef<HTMLElement | null>(null)
  const previousInput = useRef<HTMLElement | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [recentFiles, setRecentFiles] = useState<RecentProjectEntry[]>([])
  const [projects, showProjects] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const fileAccess = window.desktopAPI?.glx
  const term = query.trim().replace(/\\/g, '/').toLocaleLowerCase()
  const matches = (path: string) => path.replace(/\\/g, '/').toLocaleLowerCase().includes(term)
  const directories = recentWorkspaceLabels(state.recent).filter(item => matches(item.path))
  const labels = distinguishTabNames(recentFiles)
  const files = recentFiles.flatMap((file, i) => matches(file.path) ? [{ file, label: labels[i]! }] : [])
  const active = props.tabs?.tabs.find(tab => tab.glx && tab.id === props.tabs.activeTab)
  async function listProjects(forget?: string) {
    if (!fileAccess || loading) return
    if (forget) input.current?.focus({ preventScroll: true })
    setLoading(true); setError('')
    try { setRecentFiles(await fileAccess({ type: 'recent-projects', forget })) }
    catch (e) { setError(e instanceof Error ? e.message : '未能读取最近工程。') }
    finally { setLoading(false) }
  }
  useDismissableDetails(switcherMenu)
  useImperativeHandle(surface?.recentProjectsRef, () => () => {
    if (!fileAccess || !switcherMenu.current) return
    projectOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    showProjects(true)
    setQuery('')
    switcherMenu.current.open = true
    setOpen(true)
  })
  useEffect(() => {
    if (!open) return
    input.current?.focus()
    input.current?.select()
    if (projects) void listProjects()
  }, [open, projects])
  const close = () => {
    const menu = switcherMenu.current
    if (menu?.contains(document.activeElement)) menu.querySelector('summary')?.focus({ preventScroll: true })
    if (menu) menu.open = false
    setOpen(false)
  }
  const chooseFolder = (create: boolean) => {
    const menu = switcherMenu.current, origin = previousInput.current
    close()
    void actions.run(async () => {
      let opened = false
      await actions.openWorkspace(undefined, create, () => { opened = true })
      if (opened || !menu?.isConnected || menu.open || !origin?.isConnected) return
      if (document.activeElement === document.body || menu.contains(document.activeElement)) origin.focus({ preventScroll: true })
    })
  }
  return <details ref={switcherMenu} name="workspace-window-menu" className="lesson-workspace-switcher lesson-workspace-more"
    onToggle={event => {
      setOpen(event.currentTarget.open)
      if (!event.currentTarget.open) projectOrigin.current = null
    }}
    onFocus={event => {
      const previous = event.relatedTarget
      if (event.currentTarget.contains(previous)) return
      previousInput.current = previous instanceof HTMLElement && previous.matches('textarea, input, [contenteditable=true]') ? previous : null
    }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.key === 'Escape' && event.defaultPrevented && !event.currentTarget.open) projectOrigin.current?.focus({ preventScroll: true })
      if (!event.currentTarget.open) return
      if (event.key === 'Enter' && event.target === input.current) {
        event.preventDefault()
        event.currentTarget.querySelector<HTMLButtonElement>('.lesson-workspace-switcher-select')?.click()
        return
      }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      const choices = [...event.currentTarget.querySelectorAll<HTMLElement>('input[type=search],.lesson-workspace-switcher-select')]
      const index = choices.indexOf(event.target as HTMLElement)
      if (index < 0) return
      event.preventDefault()
      const next = index + (event.key === 'ArrowDown' ? 1 : -1)
      choices[(next + choices.length) % choices.length].focus()
    }}>
    <summary aria-label="切换工作空间" title={state.workspace ?? '选择工作空间'}>
      <Folder className="workspace-switcher-icon" size={16} aria-hidden="true" />
      <strong className="workspace-switcher-name">{state.workspace ? basename(state.workspace) : '选择工作空间'}</strong>
      <ChevronDown size={14} aria-hidden="true" />
    </summary>
    <div className="lesson-workspace-switcher-popover">
      {fileAccess && <div className="workspace-switcher-choices">
        <button type="button" aria-pressed={!projects} onClick={() => { showProjects(false); setQuery('') }}>工作空间</button>
        <button type="button" aria-pressed={projects} onClick={() => { showProjects(true); setQuery('') }}>最近工程</button>
      </div>}
      {(projects || state.recent.length > 0) && <input ref={input} type="search" aria-label={projects ? '搜索最近工程' : '搜索最近工作空间'}
        placeholder={projects ? '搜索文件名或路径' : '搜索最近工作空间'} value={query}
        onChange={event => setQuery(event.target.value)} />}
      {projects ? <div className="lesson-workspace-switcher-recent" role="group" aria-label="最近使用的工程">
        <DismissibleError message={error} onDismiss={() => setError('')} />
        {loading ? <p role="status">正在读取最近工程…</p> : !error && !files.length &&
          <p role="status">{query ? '没有匹配的工程' : '最近打开或保存的 GLX 工程会显示在这里。'}</p>}
        {!loading && files.map(({ file, label }) => <div className="lesson-workspace-switcher-row" key={file.path}>
          <button type="button" className="lesson-workspace-switcher-select" title={file.path} aria-label={file.name + ' ' + file.path}
            aria-current={surface?.mode === 'document' && active && sameWorkspacePath(active.path, file.path) ? 'page' : undefined}
            onClick={() => {
              close()
              // A new active tab reveals itself. openFile also resolves on failure,
              // so only reveal an already active tab that matches this exact file.
              if (active && sameWorkspacePath(active.path, file.path)) surface?.showDocument()
              void actions.openFile({ kind: 'file', path: file.path, name: file.name })
            }}>
            <TabName name={file.name} label={label} />
            <small dir="rtl"><bdi dir="ltr">{file.path}</bdi></small>
          </button>
          <button type="button" className="lesson-workspace-switcher-remove" title="从列表移除，保留本地文件"
            aria-label={'移除最近工程 ' + file.path} onClick={() => void listProjects(file.path)}>移除</button>
        </div>)}
      </div> : <div className="lesson-workspace-switcher-recent" role="group" aria-label="最近使用的工作空间">
        {!!state.recent.length && !directories.length && <p role="status">没有匹配的工作空间</p>}
        {directories.map(({ path: directory, name, label }) => {
          const selected = sameWorkspacePath(directory, state.workspace)
          return <div className="lesson-workspace-switcher-row" key={directory}>
            <button type="button" className="lesson-workspace-switcher-select" title={directory} aria-pressed={selected}
              onClick={() => {
                close()
                if (selected) return
                void actions.run(() => actions.openWorkspace(directory))
              }}>
              {label !== name ? <TabName name={name} label={label} /> : <strong>{name}</strong>}
              <small dir="rtl"><bdi dir="ltr">{directory}</bdi></small>
            </button>
            <button type="button" className="lesson-workspace-switcher-remove"
              aria-label={`删除工作空间 ${label}`} title="从列表删除，保留本地文件夹"
              disabled={state.busy} onClick={() => {
                switcherMenu.current?.querySelector('summary')?.focus()
                void actions.run(() => actions.removeWorkspace(directory))
              }}>删除</button>
          </div>
        })}
      </div>}
      <div className="lesson-workspace-switcher-actions">
        <button type="button" onClick={() => chooseFolder(false)}><FolderOpen size={15} aria-hidden="true" />选择其他工作空间文件夹…</button>
        <button type="button" onClick={() => chooseFolder(true)}><FolderPlus size={15} aria-hidden="true" />新建工作空间</button>
      </div>
    </div>
  </details>
}

type ChromeProps = { props: LessonWorkspaceViewProps; layout: WorkbenchLayoutController; searchRef?: RefObject<(() => void) | null> }

function WorkspaceSearch({ props, layout, searchRef, reset }: ChromeProps & { reset(): void }) {
  const surface = useWorkbenchSurface()
  const menu = useRef<HTMLDetailsElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const shortcutOrigin = useRef<HTMLElement | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  useDismissableDetails(menu)
  const { tabs, actions } = props
  const term = query.trim().toLocaleLowerCase()
  const active = surface?.mode === 'document' ? tabs?.tabs.find(tab => tab.id === tabs.activeTab) : undefined
  const labels = (open || active?.glx) && tabs ? distinguishTabNames(tabs.tabs) : []
  const selectTab = (id: string) => selectWorkspaceTab(menu.current, () => {
    tabs.setActiveTab(id)
    if (surface) surface.showDocument()
    else { layout.setContentClosed(false); actions.setMobilePane('workbench') }
  })
  const fileSearch = props.workspaceFiles && props.state.workspace && surface?.fileSearch ? {
    label: '搜索工作空间文件', Icon: Search, run: (text?: string) => {
      layout.setExplorerOpen(true)
      surface.fileSearch?.current?.(text)
    },
  } : null
  const commands = [
    { label: '资源管理器', Icon: FolderTree, run: () => layout.setExplorerOpen(true) },
    { label: '会话列表', Icon: MessagesSquare, run: () => layout.setConversationsOpen(true) },
    { label: '打开工作空间文件夹', Icon: FolderOpen, run: () => void actions.run(() => actions.openWorkspace()) },
    { label: '新建工作空间', Icon: FolderPlus, run: () => void actions.run(() => actions.openWorkspace(undefined, true)) },
    { label: '恢复默认布局', Icon: PanelsTopLeft, run: reset },
  ]
  if (active && active.kind !== 'material') {
    commands.push({ label: '保存当前文件', Icon: Save, run: () => void actions.run(async () => { await tabs.saveActiveDocument() }) },
      { label: '另存为…', Icon: SaveAll, run: () => void actions.run(async () => { await tabs.saveTab(active.id, true) }) })
    if (active.path && props.workspaceFiles && props.state.workspace) commands.push({
      label: '在工作空间定位当前文件', Icon: FolderTree, run: () => dispatchRevealInExplorer({ path: active.path, kind: 'file' }),
    })
  }
  if (surface) commands.unshift({ label: '返回果铃对话', Icon: MessageSquare, run: surface.showChat })
  if (surface && window.desktopAPI?.execution) commands.push(...sections.map(([id, label, Icon]) => ({
    label: id === 'design' && surface.studioTitle ? `${label} · ${surface.studioTitle}` : label,
    Icon, run: () => surface.openStudio(id),
  })))
  function openGlxSearch() {
    if (!active?.glx) return false
    const editor = tabs.activeDocumentTarget()?.getEditor()
    if (!editor?.openGlxSearch) return false
    editor.openGlxSearch([
      ...labels.map((name, index) => {
        const tab = tabs.tabs[index]!
        return { label: '打开 ' + name + (tab.path ? ' · ' + tab.path : ''), file: { name, path: tab.path, current: tab.id === active.id }, run: () => selectTab(tab.id) }
      }),
      ...commands,
      ...(fileSearch ? [fileSearch] : []),
    ])
    return true
  }
  function showSearch() {
    if (openGlxSearch() || !menu.current) return
    if (!menu.current.open) shortcutOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    menu.current.open = true
    input.current?.select()
  }
  useImperativeHandle(searchRef, () => showSearch)
  useEffect(() => {
    const search = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || event.shiftKey ||
        !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k' || !menu.current) return
      if (document.querySelector('[aria-modal=true]:not([hidden])')) return
      event.preventDefault()
      showSearch()
    }
    window.addEventListener('keydown', search)
    return () => window.removeEventListener('keydown', search)
  })
  const matches = commands.filter(command => command.label.toLocaleLowerCase().includes(term))
  const pathTerm = term.replace(/\\/g, '/')
  const results = labels.flatMap((label, index) => {
    const tab = tabs.tabs[index]!
    return label.toLocaleLowerCase().includes(term) || tab.path.replace(/\\/g, '/').toLocaleLowerCase().includes(pathTerm)
      ? [{ label, tab }] : []
  })
  const choose = (action: () => void, restoreFocus = false) => {
    const previous = shortcutOrigin.current
    if (menu.current) menu.current.open = false
    // Chromium can still report the hidden search input as focused until layout.
    const control = document.activeElement
    if (restoreFocus && control instanceof HTMLElement && menu.current?.contains(control)) control.blur()
    action()
    // Commands such as Save can complete without moving to another control.
    if (restoreFocus) requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return
      previous?.focus({ preventScroll: true })
      if (document.activeElement === document.body) menu.current?.querySelector('summary')?.focus({ preventScroll: true })
    })
  }
  const enterHint = <kbd aria-hidden="true">Enter</kbd>
  return <details ref={menu} name="workspace-window-menu" className="lesson-workspace-more workspace-quick-search"
    onToggle={event => {
      setOpen(event.currentTarget.open)
      if (event.currentTarget.open) {
        if (input.current?.parentElement) input.current.parentElement.scrollTop = 0
        input.current?.focus(); input.current?.select()
      } else shortcutOrigin.current = null
    }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      // useDismissableDetails closes on capture and restores the summary for pointer opens.
      if (event.key === 'Escape' && event.defaultPrevented && !event.currentTarget.open) shortcutOrigin.current?.focus({ preventScroll: true })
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
    <summary aria-label={active?.glx ? '搜索与替换' : '搜索已打开的文件和命令'}
      title={active?.glx ? '搜索与替换 (Ctrl+K)' : '搜索已打开的文件和命令 (Ctrl+K)'} aria-keyshortcuts="Control+k Meta+k"
      onClick={event => { if (openGlxSearch()) event.preventDefault() }}>
      <Search size={16} aria-hidden="true" /><span>{active?.glx ? '搜索与替换' : '搜索'}</span><kbd>Ctrl K</kbd>
    </summary>
    <div className="workspace-quick-search__panel">
      <input ref={input} type="search" placeholder="输入文件名、路径或命令" aria-label="搜索文件名、路径或命令"
        autoComplete="off" value={query} onChange={event => setQuery(event.target.value)} />
      {open && <>
        {!results.length && !matches.length && <p role="status">没有匹配的已打开文件或命令</p>}
        {results.length > 0 && <p>打开的文件</p>}
        {results.map(({ label, tab }, index) => <button key={tab.id} type="button" title={tab.path || label} aria-label={label}
          aria-current={tab.id === active?.id ? 'page' : undefined} onClick={() => choose(() => selectTab(tab.id))}>
          <TabIcon tab={tab} /><TabName name={tab.name} label={label} />
          {tab.id === active?.id && <span className="workspace-quick-search__current" aria-hidden="true">当前</span>}
          {index === 0 && enterHint}
        </button>)}
        {matches.length > 0 && <p>命令</p>}
        {matches.map(({ label, Icon, run }, index) => <button key={label} type="button" onClick={() => choose(run, true)}>
          <Icon size={16} aria-hidden="true" /><span>{label}</span>
          {!results.length && index === 0 && enterHint}
        </button>)}
        {fileSearch && <button type="button" onClick={() => choose(() => fileSearch.run(query))}>
          <Search size={16} aria-hidden="true" /><span>{fileSearch.label}{term && ' · ' + query}</span>
          {!results.length && !matches.length && enterHint}
        </button>}
      </>}
    </div>
  </details>
}

export function WorkspaceChrome({ props, layout, searchRef }: ChromeProps) {
 const { state, actions } = props;
 const surface = useWorkbenchSurface()
 const [layoutMenuOpen, setLayoutMenuOpen] = useState(false)
 const layoutMenu = useRef<HTMLDetailsElement>(null)
 useDismissableDetails(layoutMenu)
 const contentOpen = surface ? surface.mode !== 'home' : !layout.prefs.contentClosed
 const hasContent = !surface || surface.hasDocument || surface.section !== null
 const explorerVisible = layout.navVisible && layout.prefs.explorerOpen
 const conversationsVisible = layout.navVisible && layout.prefs.conversationsOpen
 const assistantVisible = !layout.prefs.chatClosed;
 const toggleExplorer = () => layout.setExplorerOpen(!explorerVisible)
 const toggleConversations = () => layout.setConversationsOpen(!conversationsVisible)
 const toggleAssistant = () => layout.toggleChatClosed();
 const closeLayout = () => {
   const menu = layoutMenu.current
   if (menu?.contains(document.activeElement)) menu.querySelector('summary')?.focus({ preventScroll: true })
   setLayoutMenuOpen(false)
 }
 const applyLayout = (preset: LayoutPreset | 'reset') => {
   if (preset === 'reset') layout.resetLayout()
   else layout.applyPreset(preset)
   if (surface?.mode === 'document' && preset !== 'content-ai') {
     props.tabs.activeDocumentTarget?.()?.getEditor()?.applyGlxLayout?.(preset === 'reset' ? 'standard' : preset)
   }
   closeLayout()
 }
 const contentAi = layout.prefs.navCollapsed && !layout.prefs.contentClosed && !layout.prefs.chatClosed && layout.prefs.assistantDock === 'right'
 const narrowDockHint = layout.sizes?.canDockRight === false ? '右侧对话暂放底部，拉宽窗口后恢复' : undefined
 const focused = layout.prefs.navCollapsed && !layout.prefs.contentClosed && layout.prefs.chatClosed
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
              aria-label="侧边栏" title={layout.navVisible ? '收起侧边栏' : '展开侧边栏'}
              aria-pressed={layout.navVisible} onMouseDown={event => {
                if (!layout.sizes.drawer || !layout.navVisible) event.preventDefault()
              }} onClick={layout.toggleNav}>
              <PanelLeft size={17} aria-hidden="true" />
            </button>
          </div>
          {props.tabs && <WorkspaceDocumentTabs props={props} layout={layout} />}
          <WorkspaceCreateMenu props={props} layout={layout} />
          <div className="lesson-workspace-toolbar-actions">
            {props.toolbarExtras}
            {contentOpen && !assistantVisible && <button type="button" title="展开果铃AI" aria-label="展开果铃AI" onClick={() => {
              layout.setChatClosed(false)
              requestAnimationFrame(() => surface?.composerRef?.current?.focus({ preventScroll: true }))
            }}><MessageSquare size={16} /></button>}
            <WorkspaceSearch props={props} layout={layout} searchRef={searchRef} reset={() => applyLayout('reset')} />
            {focused && <button type="button" title="退出专注" aria-label="退出专注"
              onMouseDown={event => event.preventDefault()} onClick={() => applyLayout('standard')}>
              <Minimize2 size={16} />退出专注
            </button>}
            <details
              ref={layoutMenu}
              name="workspace-window-menu"
              className="lesson-workspace-more lesson-layout-menu"
              onMouseDown={event => {
                // Layout clicks should leave an editor's selection and caret in place.
                if ((event.target as Element).closest('summary,button')) event.preventDefault()
              }}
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
                  <button type="button" aria-pressed={!layout.prefs.navCollapsed && !layout.prefs.contentClosed && !layout.prefs.chatClosed && layout.prefs.assistantDock === 'bottom' && layout.prefs.explorerOpen && layout.prefs.conversationsOpen && !surface?.inspectorVisible} onClick={() => applyLayout('standard')}><LayoutPresetPreview preset="standard" /><span>标准工作台</span></button>
                  <button type="button" aria-pressed={focused} onClick={() => applyLayout('content')}><LayoutPresetPreview preset="content" /><span>专注内容</span></button>
                  <button type="button" aria-pressed={!layout.prefs.navCollapsed && !layout.prefs.contentClosed && !layout.prefs.chatClosed && layout.prefs.assistantDock === 'right' && layout.prefs.explorerOpen && !layout.prefs.conversationsOpen}
                    aria-description={narrowDockHint} onClick={() => applyLayout('developer')}><LayoutPresetPreview preset="developer" /><span>开发布局</span></button>
                  {(layout.sizes?.canDockRight || contentAi) && <button type="button" aria-pressed={contentAi}
                    aria-description={narrowDockHint} onClick={() => applyLayout('content-ai')}><LayoutPresetPreview preset="content-ai" /><span>内容＋果铃AI</span></button>}
                  {narrowDockHint && <small className="lesson-layout-dock-note">{narrowDockHint}</small>}
                </div>
                <button type="button" onClick={() => { toggleExplorer(); closeLayout() }}>
                  {explorerVisible ? "收起" : "展开"}资源管理器
                </button>
                <button type="button" onClick={() => { toggleConversations(); closeLayout() }}>
                  {conversationsVisible ? "收起" : "展开"}会话列表
                </button>
                {contentOpen && <button type="button" onClick={() => { toggleAssistant(); closeLayout() }}>
                  {assistantVisible ? "收起" : "展开"}果铃AI
                </button>}
                {hasContent && <button
                  type="button"
                  onClick={() => { if (surface && contentOpen) surface.showChat(); else layout.toggleContentClosed(); closeLayout() }}
                >
                  {contentOpen ? "收起" : "展开"}内容区
                </button>}
                <button type="button" onClick={() => applyLayout('reset')}>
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
function LayoutPresetPreview({ preset }: { preset: LayoutPreset }) {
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
      {preset === 'developer' && <rect x="3" y="10" width="13" height="29" rx="1" fill="currentColor" opacity=".16" />}
      <rect x={preset === 'developer' ? 20 : 6} y="12" width={preset === 'content' ? 52 : preset === 'developer' ? 22 : 36} height="25" rx="2" fill="currentColor" opacity=".08" />
      {preset !== 'content' && <><path d="M46 9v31" fill="none" stroke="currentColor" opacity=".5" /><rect x="48" y="10" width="13" height="29" rx="1" fill="currentColor" opacity=".22" /></>}
    </>}
  </svg>
}
