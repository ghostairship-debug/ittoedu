import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, FileCode2, FileText, Images, Layers, MessageSquare, Presentation, Table2, X } from 'lucide-react'
import { useDismissableDetails } from '../../ui/useDismissableDetails'
import { DismissibleError } from '../../ui/DismissibleError'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'
import type { WorkbenchLayoutController } from './useWorkbenchLayoutPrefs'
import type { LessonFileTab } from '../controller/useDocumentTabsController'
import { useContextMenu } from '../../editing/commands/CommandMenu'
import { documentTabCommands } from './documentTabCommands'
import { WorkspaceEntryName } from './WorkspaceFileResults'
import { useWorkbenchSurface } from './WorkbenchSurface'
import { sections } from '../../workbench/studio/studioSections'
import { dispatchRevealInExplorer } from '../../workbench/revealInExplorer'
import './workspaceDocumentTabs.css'

export function WorkspaceDocumentTabs({ props, layout, hidden = false }: { props: LessonWorkspaceViewProps; layout: WorkbenchLayoutController; hidden?: boolean }) {
 const { state, actions, tabs } = props;
 const surface = useWorkbenchSurface()
 const showingDocument = !surface || surface.mode === 'document'
 const tabList = useRef<HTMLDivElement>(null);
 const lastControl = useRef<HTMLElement | null>(null)
 const menuOwner = useRef<HTMLElement | null>(null)
 const tabMenu = useContextMenu()
 const [renaming, setRenaming] = useState<LessonFileTab | null>(null)
 useLayoutEffect(() => {
   const list = tabList.current
   if (hidden || !list || tabMenu.isOpen || renaming) return
   const origin = menuOwner.current
   const removed = lastControl.current && !lastControl.current.isConnected
   menuOwner.current = null
   if (removed) lastControl.current = null
   if ((!origin && !removed) || document.activeElement !== document.body) return
   const fallback = list.querySelector<HTMLElement>('[role=tab][aria-selected=true]')
     ?? list.parentElement?.querySelector<HTMLElement>('.workspace-home-link')
   const target = origin?.isConnected ? origin : fallback
   target?.focus({ preventScroll: true })
 }, [tabMenu.isOpen, renaming, hidden, tabs.tabs, surface?.studioTabs])
 useLayoutEffect(() => {
  const list = tabList.current
  if (!list || hidden) return
  const active = list.querySelector<HTMLElement>('[role=tab][aria-selected=true]')
  const item = active?.closest('.lesson-workbench-tab') ?? active
  const fit = () => {
    list.dataset.overflow = String(list.scrollWidth > list.clientWidth)
    if (!item) return
    const bounds = item.getBoundingClientRect(), viewport = list.getBoundingClientRect()
    if (bounds.left < viewport.left) list.scrollLeft += bounds.left - viewport.left
    else if (bounds.right > viewport.right) list.scrollLeft += bounds.right - viewport.right
  }
  fit()
  if (typeof ResizeObserver === 'undefined') return
  let frame = 0
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(fit)
  })
  observer.observe(list)
  if (item) observer.observe(item)
  return () => { observer.disconnect(); cancelAnimationFrame(frame) }
 }, [tabs.activeTab, tabs.tabs, hidden, surface?.mode, surface?.section, surface?.studioTabs, surface?.studioTitle])
 const renameTab = async (name: string) => {
   if (!renaming?.documentId) throw new Error('这个标签没有可重命名的文档')
   const api = props.documentPort.documents
   if (!api?.rename) throw new Error('重命名服务尚未连接，请重新打开应用')
   if (!await tabs.drainAll([renaming.documentId])) throw new Error('当前编辑尚未同步，请完成编辑后再重命名')
   const snapshot = await api.read(renaming.documentId)
   const saved = await api.rename(snapshot.documentId, snapshot.epoch, name)
   tabs.updateDirty(renaming.path, saved.dirty); setRenaming(null); actions.refreshTree()
 }
 const tabLabels = distinguishTabNames(tabs.tabs);
 const revealContent = () => {
   if (surface) surface.showDocument()
   else { layout.setContentClosed(false); actions.setMobilePane('workbench') }
 }
 // Closing stops at the first tab that asks the teacher to keep a draft.
 const closeTabs = (targets: readonly LessonFileTab[]) => {
   void actions.run(async () => {
     for (const target of targets) {
       if (await tabs.closeTab(target)) continue
       // Office prompts are inside the document, even if its tab was already
       // active behind chat or Studio. A second close must reveal it again.
       if (!target.officeWindowSuspended && (target.kind === 'word' || target.kind === 'spreadsheet' || target.kind === 'presentation')) revealContent()
       return
     }
   })
 };
 const openTabMenu = (at: { x: number; y: number }, owner: HTMLElement, tab: LessonFileTab, index: number) => {
   menuOwner.current = owner
   const all = [...tabs.tabs];
   tabMenu.open(at, `${tabLabels[index]} 标签菜单`, documentTabCommands({ index, count: all.length, saved: Boolean(tab.path) }, {
     save: tab.kind === 'material' ? undefined : asCopy => void actions.run(async () => {
       // Reveal the owner of an error or a project retry dialog. A cancelled
       // native picker also returns false and should leave the active tab alone.
       let needsAttention = false
       const saved = await tabs.saveTab(tab.id, asCopy, () => { needsAttention = true })
       if (saved === undefined) throw new Error('当前文件尚未就绪，请稍后重试保存')
       if (!saved && (asCopy ? needsAttention : tab.path) && (!showingDocument || tabs.activeTab !== tab.id)) {
         tabs.setActiveTab(tab.id)
         revealContent()
       }
     }),
     close: () => closeTabs([tab]),
     rename: tab.documentId ? () => setRenaming(tab) : undefined,
     closeOthers: () => closeTabs(all.filter(other => other.id !== tab.id)),
     closeRight: () => closeTabs(all.slice(index + 1)),
     closeAll: () => closeTabs(all),
     copyPath: () => { void navigator.clipboard.writeText(tab.path).catch(() => {}) },
     locate: tab.path && props.workspaceFiles && state.workspace
       ? () => dispatchRevealInExplorer({ path: tab.path, kind: 'file' }) : undefined,
     reveal: () => { void actions.run(async () => {
       if (tab.documentId) {
         if (!props.documentPort.documents?.reveal) throw new Error('文档服务尚未连接')
         await props.documentPort.documents.reveal(tab.documentId)
         return
       }
       const files = props.workspaceFiles, directory = state.workspace ?? tab.lesson?.identity.normalizedDirectory
       if (!files || !directory) throw new Error('工作空间文件服务尚未连接')
       const root = await files({ type: 'root', directory })
       const filename = tab.path.replace(/\\/g, '/'), rootPath = root.resolvedPath.replace(/\\/g, '/').replace(/\/$/, '')
       if (!filename.toLowerCase().startsWith(`${rootPath.toLowerCase()}/`)) throw new Error('该文件不在当前授权工作空间内')
       const parts = filename.slice(rootPath.length + 1).split('/'); let entryId = root.rootEntryId
       for (const name of parts) {
         let cursor: string | undefined, found: string | undefined
         do {
           const page = await files({ type: 'list', workspaceId: root.workspaceId, directoryEntryId: entryId, cursor })
           const entry = page.entries.find(item => item.status === 'accessible' && item.name === name)
           if (entry?.status === 'accessible') found = entry.entryId
           cursor = page.nextCursor
         } while (!found && cursor)
         if (!found) throw new Error('文件位置已改变，请刷新文件列表')
         entryId = found
       }
       await files({ type: 'reveal', operationId: crypto.randomUUID(), workspaceId: root.workspaceId, entryId })
     }) },
     openExternal: () => {
       void actions.run(async () => {
         const result = await props.operation({ operation: 'open-external', path: tab.path });
         if (result.opened === false) throw new Error(`无法用系统应用打开 ${tab.name}：${result.openError ?? '没有可用的关联程序'}`);
       });
     },
   }));
 };

 const selectedDocument = showingDocument && tabs.activeTab
 const selectedTool = surface?.mode === 'studio' ? surface.section : undefined
 const focusFirst = !selectedTool && !selectedDocument
 return (
      <div className="workspace-document-tabs" hidden={hidden}>
      {surface && <button type="button" className="workspace-home-link" aria-label="返回果铃对话" title="返回果铃对话"
        aria-pressed={surface.mode === 'home'} onClick={surface.showChat}>
        <MessageSquare size={16} aria-hidden="true" />
      </button>}
      {!surface && !state.lesson && !tabs.tabs.length && <span className="workspace-home-label"><Layers size={15} aria-hidden="true" />工作台</span>}
      <div ref={tabList} role="tablist" aria-label="打开的文件" onKeyDown={moveBetweenTabs}
        onFocusCapture={event => { lastControl.current = event.target }}
        onBlurCapture={event => {
          if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) lastControl.current = null
        }}>
        {state.lesson && (
          <button
            type="button"
            role="tab"
            aria-selected={showingDocument && tabs.activeTab === "materials"}
            tabIndex={focusFirst || selectedDocument === 'materials' ? 0 : -1}
            onClick={() => { tabs.setActiveTab("materials"); revealContent() }}
          >
            材料
          </button>
        )}
        {tabs.tabs.map((tab, index) => (
          <TabButton
            key={tab.id}
            tab={tab}
            label={tabLabels[index]!}
            active={showingDocument && tabs.activeTab === tab.id}
            focusable={focusFirst && !state.lesson && index === 0}
            onSelect={() => { tabs.setActiveTab(tab.id); revealContent() }}
            onMenu={(at, owner) => openTabMenu(at, owner, tab, index)}
            onClose={() => closeTabs([tab])}
          />
        ))}
        {surface?.studioTabs.map((id, index) => {
          const [, label, Icon] = sections.find(([key]) => key === id)!
          const selected = surface.mode === 'studio' && surface.section === id
          const title = id === 'design' && surface.studioTitle ? surface.studioTitle : label
          return <div key={id} className="lesson-workbench-tab" data-selected={selected}>
            <button type="button" role="tab" aria-selected={selected} aria-label={label} title={title}
              tabIndex={selected || focusFirst && !state.lesson && !tabs.tabs.length && !index ? 0 : -1}
              onClick={() => surface.openStudio(id)}>
              <Icon size={15} aria-hidden="true" className="workspace-tab-icon" />
              <span>{title}</span>
            </button>
            {selected && id === 'design' && <div ref={surface.mountStudioMenu} className="workspace-studio-menu-host" />}
            <button type="button" className="lesson-icon-button" tabIndex={selected ? 0 : -1} aria-label={'关闭 ' + label + ' 标签页'}
              title={'关闭 ' + label} onClick={() => surface.closeStudio(id)}>
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        })}
      </div>
        {tabs.tabs.length + Number(Boolean(state.lesson)) + (surface?.studioTabs.length ?? 0) > 1 && <TabSearch
          files={tabs.tabs} labels={tabLabels} active={showingDocument ? tabs.activeTab : null}
          materials={Boolean(state.lesson)}
          select={id => { tabs.setActiveTab(id); revealContent() }} />}

        {tabMenu.element}
        {renaming && <RenameTab tab={renaming} busy={state.busy} run={actions.run}
          onCancel={() => setRenaming(null)} onRename={renameTab} />}
      </div>
 );
}

function RenameTab({ tab, busy, run, onCancel, onRename }: {
  tab: LessonFileTab
  busy: boolean
  run: LessonWorkspaceViewProps['actions']['run']
  onCancel(): void
  onRename(name: string): Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(tab.name)
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const node = dialog.current!, field = input.current!
    node.showModal()
    const suffix = field.value.lastIndexOf('.')
    field.focus()
    field.setSelectionRange(0, suffix > 0 ? suffix : field.value.length)
    return () => node.close()
  }, [])
  const submit = async () => {
    setError('')
    try { await onRename(name.trim()) }
    catch (reason) {
      setError(reason instanceof Error ? reason.message : '未能重命名，请检查文件名后重试。')
      input.current?.focus()
    }
  }
  return <dialog ref={dialog} className="workspace-tab-rename" aria-label="重命名文档"
    onCancel={event => { event.preventDefault(); if (!busy) onCancel() }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault()
    }}>
    <form className="lesson-modal" onSubmit={event => {
      event.preventDefault()
      if (!busy && name.trim()) void run(submit)
    }}>
      <h3>重命名</h3>
      {tab.path && <p className="workspace-tab-rename__path" title={tab.path}>{tab.path}</p>}
      <label>名称<input ref={input} aria-label="文档名称" value={name} readOnly={busy}
        onChange={event => { setName(event.target.value); setError('') }} /></label>
      <p>{tab.glx ? '只改文件名，工程标题、页面名称和正文保持不变。' : '作品内容和未保存的编辑保持不变。'}请保留文件扩展名。</p>
      <DismissibleError message={error} onDismiss={() => { setError(''); input.current?.focus() }} />
      <div className="lesson-modal-actions">
        <button type="button" disabled={busy} onClick={onCancel}>取消</button>
        <button type="submit" disabled={busy || !name.trim()}>保存名称</button>
      </div>
    </form>
  </dialog>
}

function moveBetweenTabs(event: KeyboardEvent<HTMLDivElement>) {
  const { key, target, currentTarget } = event
  if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
    event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !(target instanceof HTMLButtonElement) ||
    !target.matches('[role=tab]') || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return
  const tabs = [...currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]')]
  const index = tabs.indexOf(target)
  const next = key === 'Home' ? 0 : key === 'End' ? tabs.length - 1 :
    (index + (key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length
  event.preventDefault()
  event.stopPropagation()
  tabs[next]?.focus({ preventScroll: true })
  if (index !== next || target.getAttribute('aria-selected') !== 'true') tabs[next]?.click()
}

function TabName({ name, label }: { name: string; label: string }) {
  const folder = label === name ? '' : label.slice(0, -name.length - ' / '.length)
  // The first segment in the distinguishing suffix can carry the class or edition.
  // Give its ending room even when all tabs share the immediate parent folder.
  const split = folder.indexOf(' / ')
  return <span className="workspace-tab-caption">
    <WorkspaceEntryName name={name} folder={false} />
    {folder && <small>
      <WorkspaceEntryName name={split < 0 ? folder : folder.slice(0, split)} folder />
      {split > 0 && <span className="workspace-tab-folder-end">{folder.slice(split)}</span>}
    </small>}
  </span>
}

function TabButton({
  tab,
  label,
  active,
  focusable,
  onSelect,
  onClose,
  onMenu,
}: {
  tab: LessonFileTab;
  label: string;
  active: boolean;
  focusable: boolean;
  onSelect(): void;
  onClose(): void;
  onMenu(at: { x: number; y: number }, owner: HTMLElement): void;
}) {
  const owner = useRef<HTMLButtonElement>(null)
  return (
    <span className="lesson-workbench-tab" data-selected={active} onContextMenu={event => {
      event.preventDefault()
      if (owner.current) onMenu({ x: event.clientX, y: event.clientY }, owner.current)
    }}>
      <button
        ref={owner}
        type="button"
        role="tab"
        tabIndex={active || focusable ? 0 : -1}
        title={tab.path || label}
        aria-label={label + (tab.dirty ? '未保存' : '')}
        aria-selected={active}
        onClick={onSelect}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
            !(event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey)) return
          event.preventDefault()
          const rect = event.currentTarget.getBoundingClientRect()
          onMenu({ x: rect.left, y: rect.bottom }, event.currentTarget)
        }}
      >
        <TabIcon tab={tab} />
        <TabName name={tab.name} label={label} />
        {tab.dirty && <i aria-label="未保存" title="未保存" />}
      </button>
      <button
        type="button"
        className="lesson-icon-button"
        tabIndex={active ? 0 : -1}
        aria-label={`关闭 ${label}`}
        title={`关闭 ${label}`}
        onClick={event => { event.stopPropagation(); onClose() }}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </span>
  );
}

/** Give colliding basenames the shortest directory suffix that identifies each tab. */
export function distinguishTabNames(tabs: readonly LessonFileTab[]): string[] {
  const labels = tabs.map(tab => tab.name)
  const groups = new Map<string, number[]>()
  tabs.forEach((tab, index) => {
    const key = tab.name.toLocaleLowerCase()
    groups.set(key, [...(groups.get(key) ?? []), index])
  })
  for (const indexes of groups.values()) {
    if (indexes.length < 2) continue
    const directories = indexes.map(index => tabs[index]!.path.replace(/\\/g, '/').split('/').filter(Boolean).slice(0, -1))
    const maximum = Math.max(1, ...directories.map(parts => parts.length))
    let suffixes: string[] = []
    for (let depth = 1; depth <= maximum; depth++) {
      suffixes = directories.map(parts => parts.slice(-depth).join(' / ') || '未保存')
      if (new Set(suffixes.map(value => value.toLocaleLowerCase())).size === indexes.length) break
    }
    const totals = new Map<string, number>(), used = new Map<string, number>()
    suffixes.forEach(value => totals.set(value.toLocaleLowerCase(), (totals.get(value.toLocaleLowerCase()) ?? 0) + 1))
    indexes.forEach((index, offset) => {
      const suffix = suffixes[offset]!, key = suffix.toLocaleLowerCase()
      const ordinal = (used.get(key) ?? 0) + 1; used.set(key, ordinal)
      labels[index] = `${suffix}${(totals.get(key) ?? 0) > 1 ? ` (${ordinal})` : ''} / ${tabs[index]!.name}`
    })
  }
  return labels
}


export function TabIcon({ tab }: { tab: LessonFileTab }) {
  const Icon = tab.kind === 'presentation' ? Presentation
    : tab.kind === 'spreadsheet' ? Table2
    : tab.glx ? Layers
    : tab.kind === 'media' ? Images
    : /\.html?$/i.test(tab.name) ? FileCode2 : FileText
  return <Icon size={15} aria-hidden="true" className="workspace-tab-icon" data-format={tab.kind} />
}

/** Both search menus can leave their hidden input focused until the next layout. */
export function selectWorkspaceTab(menu: HTMLDetailsElement | null, action: () => void) {
  const from = document.activeElement
  if (from instanceof HTMLElement && menu && !menu.open && menu.contains(from)) from.blur()
  action()
  requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return
    document.querySelector<HTMLElement>('[role=tablist][aria-label="打开的文件"] [role=tab][aria-selected=true]')?.focus({ preventScroll: true })
  })
}

function TabSearch({ files, labels, active, select, materials }: {
  files: readonly LessonFileTab[]
  labels: readonly string[]
  active: string | null
  materials: boolean
  select(id: string): void
}) {
  const ref = useRef<HTMLDetailsElement>(null)
  const surface = useWorkbenchSurface()
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  useDismissableDetails(ref)
  const search = query.trim().toLocaleLowerCase()
  const results = files.map((tab, index) => ({ tab, label: labels[index]! }))
    .filter(({ tab, label }) => !search || [label, tab.path].some(part => part.toLocaleLowerCase().includes(search)))
  const showMaterials = materials && '材料'.includes(search)
  const tools = surface?.studioTabs.flatMap(id => {
    const [, label, Icon] = sections.find(([key]) => key === id)!
    const title = id === 'design' && surface.studioTitle ? surface.studioTitle : label
    return [title, label].some(part => part.toLocaleLowerCase().includes(search)) ? [{ id, title, Icon }] : []
  }) ?? []
  const activate = (action: () => void) => {
    if (ref.current) ref.current.open = false
    selectWorkspaceTab(ref.current, action)
  }
  return <details ref={ref} name="workspace-window-menu" className="workspace-tab-search lesson-workspace-more"
    onToggle={event => {
      if (event.currentTarget.open) input.current?.focus()
      else setQuery('')
    }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.key === 'Escape') ref.current?.querySelector('summary')?.focus()
      if (!event.currentTarget.open || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
      const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('input,button')]
      const index = controls.indexOf(event.target as HTMLElement)
      event.preventDefault()
      const next = index + (event.key === 'ArrowDown' ? 1 : -1)
      controls[(next + controls.length) % controls.length]?.focus()
    }}>
    <summary aria-label="查找打开的标签页" title="查找打开的标签页"><ChevronDown size={16} aria-hidden="true" /></summary>
    <div className="workspace-tab-search__panel">
      <input ref={input} type="search" aria-label="按文件名或路径查找" placeholder="搜索文件名或路径"
        autoComplete="off" value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.key !== 'Enter') return
          event.preventDefault()
          ref.current?.querySelector('button')?.click()
        }} />
      {!showMaterials && !results.length && !tools.length && <p role="status">没有匹配的标签页</p>}
      {showMaterials && <button type="button" aria-current={active === 'materials' ? 'page' : undefined}
        onClick={() => activate(() => select('materials'))}><Layers size={15} aria-hidden="true" />材料</button>}
      {results.map(({ tab, label }) => <button key={tab.id} type="button"
        title={tab.path || label} aria-current={active === tab.id ? 'page' : undefined}
        aria-label={label + (tab.dirty ? '未保存' : '')}
        onClick={() => activate(() => select(tab.id))}>
        <TabIcon tab={tab} /><TabName name={tab.name} label={label} />{tab.dirty && <i aria-label="未保存" />}
      </button>)}
      {tools.map(({ id, title, Icon }) => <button key={id} type="button" title={title}
        aria-current={surface?.mode === 'studio' && surface.section === id ? 'page' : undefined}
        onClick={() => activate(() => surface?.openStudio(id))}>
        <Icon size={15} aria-hidden="true" /><span>{title}</span>
      </button>)}
    </div>
  </details>
}
