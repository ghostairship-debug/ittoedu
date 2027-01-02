import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'
import { useWorkbenchLayoutPrefs } from './useWorkbenchLayoutPrefs'
import { WorkspaceChrome } from './WorkspaceChrome'
import { selectWorkspaceTab } from './WorkspaceDocumentTabs'
import { WorkspaceResources } from './WorkspaceResources'
import type { WorkspaceMediaSource } from '../workspaceMediaSourceContext'
import { WorkspaceContentHost } from './WorkspaceContentHost'
import { XlsxChartSourceTabs } from '../../documentFiles/html/useXlsxChartSources'
import { HtmlTableLinks, useTableLinks } from '../../workbench/xlsxTableLinks'
import type { ExcelTableSource } from '../../documentFiles/html/htmlTableFigureSource'
import { WorkspaceSessionHost } from './WorkspaceSessionHost'
import { WorkspaceGrid } from './WorkspaceGrid'
import { WorkbenchSessionPortalProvider } from '../../workbench/WorkbenchSessionPortal'
import { WorkspaceMediaSourceProvider } from '../workspaceMediaSourceContext'
import { ElementTextCardLayer } from '../../workbench/elementCards/ElementTextCards'
import { WorkbenchSurfaceContext, type WorkbenchSurface } from './WorkbenchSurface'
import { WorkspaceStart } from './WorkspaceStart'
import { DismissibleError } from '../../ui/DismissibleError'
import type { StudioSection } from '../../workbench/studio/WorkflowStudio'
export type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'

function OpeningFile({ file, background }: {
  file: NonNullable<LessonWorkspaceViewProps['state']['openingFile']>
  background(): void
}) {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 300)
    return () => clearTimeout(timer)
  }, [])
  if (!visible) return null
  return <div className="workspace-opening-file">
    <LoaderCircle size={17} aria-hidden="true" />
    <div role="status" title={file.path}>正在打开 <bdi>{file.name}</bdi></div>
    <button type="button" onMouseDown={event => event.preventDefault()} onClick={background}
      title="打开后只添加标签，留在当前界面">后台打开</button>
  </div>
}

export function LessonWorkspaceView(props: LessonWorkspaceViewProps & { revealActiveTab?: RefObject<(() => void) | null> }) {
  const { state, tabs, actions } = props
  const studioReference = useRef<(() => string) | null>(null)
  const search = useRef<(() => void) | null>(null)
  const recentProjectsRef = useRef<(() => void) | null>(null)
  const fileSearch = useRef<((query?: string) => void) | null>(null)
  const workflowPicker = useRef<(() => void) | null>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const studioEdit = useRef<((instruction: string) => void) | null>(null)
  const [timeline, setTimeline] = useState<WorkbenchSurface['timeline']>()
  const clipEdit = useRef<((snapshot: string, instruction: string) => boolean) | null>(null)
  const canvasReference = useRef<(() => string) | null>(null)
  const [studioHost, mountStudio] = useState<HTMLDivElement | null>(null)
  const [studioTitle, setStudioTitle] = useState('')
  const [studioMenuHost, mountStudioMenu] = useState<HTMLDivElement | null>(null)
  const [inspectorHost, mountInspector] = useState<HTMLDivElement | null>(null)
  const [storyboardInspectorHost, mountStoryboard] = useState<HTMLDivElement | null>(null)
  const [boardInspectorHost, mountBoard] = useState<HTMLDivElement | null>(null)
  const [section, setSection] = useState<StudioSection | null>(null)
  const [studioTabs, setStudioTabs] = useState<StudioSection[]>([])
  const [studioVisible, setStudioVisible] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const hasDocument = Boolean(tabs.activeTab && (state.lesson || tabs.tabs.length))
  const layout = useWorkbenchLayoutPrefs(hasDocument || studioVisible)
  const mode = layout.prefs.contentClosed ? 'home'
    : studioVisible && section ? 'studio' : hasDocument ? 'document' : 'home'
  const inspector = mode === 'studio' && (section === 'design' || section === 'storyboard' || section === 'board') ? section : null
  const inspectorVisible = inspector !== null && layout.prefs.openInspectors.includes(inspector)
  const foreground = mode === 'document' ? tabs.tabs.find(tab => tab.id === tabs.activeTab) : undefined
  useLayoutEffect(() => {
    tabs.setDocumentVisible(mode === 'document')
    props.onActiveDocumentChange?.(foreground ? { kind: foreground.kind, name: foreground.name } : null)
  }, [mode, foreground?.kind, foreground?.name, props.onActiveDocumentChange])
  const showDocument = () => {
    layout.dismissDrawer()
    setStudioVisible(false)
    layout.setContentClosed(false)
    actions.setMobilePane('workbench')
  }
  useImperativeHandle(props.revealActiveTab, () => () => selectWorkspaceTab(null, showDocument))
  const showChat = () => {
    actions.backgroundOpen()
    const previous = document.activeElement
    layout.dismissDrawer()
    layout.setContentClosed(true)
    actions.setMobilePane('chat')
    requestAnimationFrame(() => {
      if (document.activeElement !== previous && document.activeElement !== document.body) return
      composerRef.current?.focus()
    })
  }
  const openStudio = (next: StudioSection) => {
    actions.backgroundOpen()
    layout.dismissDrawer()
    setStudioTabs(current => current.includes(next) ? current : [...current, next])
    setSection(next)
    setStudioVisible(true)
    layout.setContentClosed(false)
    actions.setMobilePane('workbench')
  }
  const closeStudio = (target = section) => {
    if (!target) return
    if (target === 'design') setStudioTitle('')
    const remaining = studioTabs.filter(item => item !== target)
    setStudioTabs(remaining)
    if (target !== section) return
    setSection(remaining[Math.min(studioTabs.indexOf(target), remaining.length - 1)] ?? null)
    if (!remaining.length) {
      setStudioVisible(false)
      if (!hasDocument) showChat()
    }
  }
  const expand = () => {
    layout.dismissDrawer()
    setExpanded(true)
    layout.setChatClosed(false)
  }
  // Closing a background document also changes the controller's active ID
  // when it picks a fallback. That is not a request to leave chat or Studio.
  const previousActive = useRef(tabs.activeTab)
  useLayoutEffect(() => {
    const previous = previousActive.current
    previousActive.current = tabs.activeTab
    if (hasDocument && (!previous || previous === 'materials' || tabs.tabs.some(tab => tab.id === previous))) showDocument()
  }, [tabs.activeTab, hasDocument])
  useLayoutEffect(() => {
    setSection(null)
    setStudioTabs([])
    setStudioTitle('')
    setStudioVisible(false)
    setExpanded(false)
  }, [state.workspace])
  const canvas = tabs.tabs.find(tab => tab.id === tabs.activeTab && tab.glx)
  const surface: WorkbenchSurface = {
    offlineDelivery: canvas?.documentId && window.desktopAPI?.glx ? { name: canvas.path || canvas.name, open: () => void actions.run(async () => {
      const editor = tabs.activeDocumentTarget()?.getEditor()
      if (!editor?.openGlxOffline || editor.session.documentId !== canvas.documentId) throw new Error('当前工程尚未就绪。')
      const navigation = tabs.captureNavigationIdentity()
      if (!await editor.session.drain()) throw new Error('请先处理当前工程中正在编辑的内容。')
      if (navigation === tabs.captureNavigationIdentity()) editor.openGlxOffline()
    }) } : undefined,
    composerRef, workflowPicker, fileSearch, recentProjectsRef, openSearch: () => search.current?.(),
    mode, hasDocument, section, studioTabs, studioReference, studioEdit, clipEdit, canvasReference, timeline, setTimeline, studioHost, mountStudio, openStudio, closeStudio, showChat, showDocument,
    studioTitle, setStudioTitle, studioMenuHost, mountStudioMenu, inspectorHost, storyboardInspectorHost, boardInspectorHost,
    inspectorVisible,
    showInspector: () => { if (inspector) layout.setInspectorOpen(inspector, true) },
    toggleInspector: () => { if (inspector) layout.setInspectorOpen(inspector, !inspectorVisible) },
    assistantDock: layout.sizes.dock,
    chatClosed: layout.prefs.chatClosed, setEditorChat: layout.setEditorChat, setChatClosed: layout.setChatClosed,
    setAssistantDock: layout.sizes.canDockRight ? layout.setAssistantDock : undefined,
    expand, expanded, setExpanded,
    revealComposer: () => { if (layout.prefs.chatClosed) layout.setChatClosed(false) },
    welcomeActions: <WorkspaceStart host={props}
      openStudio={window.desktopAPI?.execution ? openStudio : undefined}
      revealFiles={() => { layout.setExplorerOpen(true); actions.setMobilePane('navigation') }} />,
  }
  const htmlTables = useTableLinks<ExcelTableSource>(tabs.tabs, state.workspace)
  const files = props.workspaceFiles
  const glxActive = mode === 'document' && !!canvas
  const placeOriginal: WorkspaceMediaSource['placeOriginal'] = glxActive && files
    ? (workspaceId, entryId, embedded) => void actions.run(async () => {
      const editor = tabs.activeDocumentTarget()?.getEditor()
      if (!editor?.insertGlx) throw new Error('当前工程尚未就绪。')
      const navigation = tabs.captureNavigationIdentity()
      await editor.insertGlx(async () => {
        const entry = await files({ type: 'resolve', workspaceId, entryId })
        if (navigation !== tabs.captureNavigationIdentity()) return
        const source = await actions.prepareGlxSource({ path: entry.resolvedPath, embedded })
        return navigation === tabs.captureNavigationIdentity() ? source : undefined
      })
    }) : undefined
  return <WorkspaceMediaSourceProvider directory={state.workspace} files={files} workbookTabs={tabs} placeOriginal={placeOriginal}>
    <XlsxChartSourceTabs value={tabs.tabs}>
    <WorkbenchSessionPortalProvider><WorkbenchSurfaceContext.Provider value={surface}>
    <div className="lesson-workspace-shell" data-execution={true} data-surface={mode}>
      <WorkspaceChrome props={props} layout={layout} searchRef={search} />
      {state.openingFile && <OpeningFile key={state.openingFile.path} file={state.openingFile} background={actions.backgroundOpen} />}
      <DismissibleError className="lesson-workspace-error" message={state.error} onDismiss={actions.dismissError} />
      {state.importingCourse && <div role="status" className="lesson-workspace-import-status">正在导入原件… <button type="button" onClick={actions.cancelImportGlx}>取消导入</button></div>}
      <WorkspaceGrid layout={layout} mobilePane={state.mobilePane} selectPane={actions.setMobilePane}
        inspectors={<>
          {studioTabs.includes('design') && <div className="studio studio-side-host" hidden={section !== 'design'} ref={mountInspector} />}
          {studioTabs.includes('storyboard') && <div className="studio studio-side-host" hidden={section !== 'storyboard'} ref={mountStoryboard} />}
          {studioTabs.includes('board') && <div className="studio studio-side-host" hidden={section !== 'board'} ref={mountBoard} />}
        </>}
        resources={<WorkspaceResources props={props} layout={layout} />}
        content={<HtmlTableLinks.Provider value={htmlTables}>
          <WorkspaceContentHost props={props} layout={layout} />
        </HtmlTableLinks.Provider>}
        assistant={<WorkspaceSessionHost props={props} />} />
      <ElementTextCardLayer />
    </div>
    </WorkbenchSurfaceContext.Provider></WorkbenchSessionPortalProvider>
    </XlsxChartSourceTabs>
  </WorkspaceMediaSourceProvider>
}
