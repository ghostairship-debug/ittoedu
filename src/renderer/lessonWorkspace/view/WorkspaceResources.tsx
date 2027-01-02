import { useEffect, useRef, useState } from 'react'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { Folder, FolderOpen, Workflow, ChevronRight, ChevronDown } from 'lucide-react'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'
import { DEFAULT_PREFS, LAYOUT_LIMITS, type WorkbenchLayoutController } from './useWorkbenchLayoutPrefs'
import { LessonDirectoryTree } from './LessonDirectoryTree'
import { WorkbenchSplitter } from './WorkbenchSplitter'
import { WorkbenchSessionDock } from '../../workbench/WorkbenchSessionPortal'
import { useWorkbenchSurface } from './WorkbenchSurface'
import { WorkspaceFileToolsHost, type WorkspaceFileTarget } from './WorkspaceFilesTree'

export function WorkspaceResources({ props, layout }: {
 props: LessonWorkspaceViewProps; layout: WorkbenchLayoutController
}) {
 const { state, actions } = props
 const surface = useWorkbenchSurface()
 const currentFilePath = !surface || surface.mode === 'document'
   ? props.tabs?.tabs.find(tab => tab.id === props.tabs.activeTab)?.path : undefined
 const navigation = useRef<HTMLDivElement>(null)
 const [fileTools, setFileTools] = useState<HTMLDivElement | null>(null)
 const [height, setHeight] = useState(700)
 useEffect(() => {
   if (!navigation.current || typeof ResizeObserver === 'undefined') return
   const observer = new ResizeObserver(() => setHeight(navigation.current?.clientHeight || 700))
   observer.observe(navigation.current); return () => observer.disconnect()
 }, [])
 const { explorerOpen, conversationsOpen } = layout.prefs
 const split = explorerOpen && conversationsOpen && !!state.workspace
 // A short drawer still needs a header, a search field and a readable first row on
 // each side of the 5px divider. Constrain the display without rewriting the saved ratio.
 const usable = Math.max(0, height - 5)
 const minGroup = Math.min(120, usable / 2)
 const sessionMin = Math.max(height * LAYOUT_LIMITS.sessionsRatio.min, minGroup)
 const sessionMax = Math.max(sessionMin, Math.min(height * LAYOUT_LIMITS.sessionsRatio.max, usable - minGroup))
 const sessionHeight = Math.max(sessionMin, Math.min(sessionMax, height * layout.prefs.sessionsRatio))
 const toolbar = surface && explorerOpen && state.workspace && props.workspaceFiles
 const selectFile = (entry: Parameters<typeof actions.openFile>[0], target?: WorkspaceFileTarget) => {
   // A new active tab reveals itself on success. Until then the user may
   // still be working in chat or Studio, including after a failed open.
   if (!surface) { layout.setContentClosed(false); actions.setMobilePane('workbench') }
   else if (props.tabs.tabs.some(tab => tab.id === props.tabs.activeTab && sameWorkspacePath(tab.path, entry.path))) surface.showDocument()
   else layout.dismissDrawer()
   if (!target) { void actions.openFile(entry); return }
   if (target === 'source') {
     void actions.run(() => props.tabs.openTab({ kind: 'document', path: entry.path, name: entry.name, lesson: state.lesson }))
     return
   }
   void actions.run(async () => {
     if ('fieldId' in target || 'word' in target || 'cell' in target && !target.embedded) {
       await actions.openFile(entry)
       await props.tabs.revealOfficeField(entry.path, 'fieldId' in target ? { id: target.fieldId } : target)
       return
     }
     await actions.openFile(entry)
     props.tabs.revealGlx(entry.path, target)
   })
 }
 return <nav className="lesson-workspace-navigation" aria-label="工作空间导航" data-explorer-open={explorerOpen} data-conversations-open={conversationsOpen}>
   <div className="workspace-sidebar-groups" ref={navigation}>
   <section className="lesson-workspace-pane lesson-workspace-files" data-collapsed={!explorerOpen} aria-label="资源管理器"
     style={explorerOpen && conversationsOpen && !state.workspace ? { flex: '0 0 auto' } : undefined}>
     <header>
       <button type="button" className="workspace-group-toggle"
         aria-label={explorerOpen ? '收起资源管理器' : '展开资源管理器'} title={explorerOpen ? '收起资源管理器' : '展开资源管理器'}
         aria-expanded={explorerOpen} onMouseDown={event => event.preventDefault()} onClick={() => layout.setExplorerOpen(!explorerOpen)}>
         {explorerOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
         {!toolbar && <strong>工作空间文件</strong>}
       </button>
       {surface?.workflowPicker && window.desktopAPI?.workflowLibrary && <button type="button" className="workspace-group-toggle"
         onClick={() => { layout.dismissDrawer(); surface.workflowPicker?.current?.() }}><Workflow size={14}/>工作流</button>}
       {toolbar && <div ref={setFileTools} className="workspace-file-tools-host" />}
     </header>
     {state.workspace ? <div className="lesson-pane-body" hidden={!explorerOpen}>
       {!props.workspaceFiles && <button type="button" className="workspace-tree-root" aria-label="工作空间根目录" title={state.workspace} onClick={() => actions.setSelectedDirectory(state.workspace!)}><Folder size={16} aria-hidden="true" /><span>{state.workspace.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || state.workspace}</span></button>}
       <WorkspaceFileToolsHost.Provider value={fileTools}>
       <LessonDirectoryTree refreshVersion={state.treeVersion} files={props.workspaceFiles} directory={state.workspace} operation={props.operation}
         currentFilePath={currentFilePath} onFile={selectFile}
         onOpenFolder={(workspaceId, entryId) => void actions.run(() => actions.openWorkspace({ workspaceId, entryId }))}
         onDirectory={actions.setSelectedDirectory} onSaveDirectoryChange={props.onSaveDirectoryChange}
         onImportGlx={path => void actions.run(async () => {
           if (!await actions.importGlx(path ? { path } : undefined)) return
           if (surface) surface.showDocument()
           else { layout.setContentClosed(false); actions.setMobilePane('workbench') }
         })} />
       </WorkspaceFileToolsHost.Provider>
     </div> : <div className="lesson-pane-body workspace-empty-files" hidden={!explorerOpen}>
       <button type="button" onClick={() => void actions.run(() => actions.openWorkspace())}><FolderOpen size={16} aria-hidden="true" />打开文件夹</button>
     </div>}
   </section>
   <div className="lesson-workspace-section-splitter" hidden={!split}>
     {split && layout.navVisible && <WorkbenchSplitter label="调整资源管理器与会话列表高度" orientation="horizontal" direction={-1} value={sessionHeight}
       min={sessionMin} max={sessionMax} onReset={() => layout.setSessionsRatio(DEFAULT_PREFS.sessionsRatio)}
       onResizeStart={layout.beginResize} onResizeEnd={layout.endResize}
       onResizeDelta={delta => layout.setSessionsRatio((sessionHeight + delta) / height)} />}
   </div>
   <section className="lesson-workspace-pane lesson-workspace-sessions" data-collapsed={!conversationsOpen} aria-label="会话管理区"
     style={conversationsOpen ? { flex: split ? `0 0 ${sessionHeight / height * 100}%` : '1 1 auto', maxHeight: 'none' } : undefined}>
     <button type="button" className="workspace-group-toggle workspace-sessions-toggle"
       aria-label={conversationsOpen ? '收起会话列表' : '展开会话列表'}
       title={conversationsOpen ? '收起会话列表' : '展开会话列表'}
       aria-expanded={conversationsOpen} onMouseDown={event => event.preventDefault()} onClick={() => layout.setConversationsOpen(!conversationsOpen)}>
       {conversationsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
       <strong>会话</strong>
     </button>
     <div hidden={!conversationsOpen} className="workbench-session-region"><WorkbenchSessionDock /></div>
   </section>
   </div>
 </nav>
}
