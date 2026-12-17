import { useLayoutEffect, useRef, useState } from 'react'
import type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'
import { useWorkbenchLayoutPrefs } from './useWorkbenchLayoutPrefs'
import { WorkspaceChrome } from './WorkspaceChrome'
import { WorkspaceResources } from './WorkspaceResources'
import { useWorkspaceOriginalPlacement } from '../../composition/WorkspaceOriginalPlacement'
import { WorkspaceContentHost } from './WorkspaceContentHost'
import { XlsxChartSourceTabs } from '../../documentFiles/html/useXlsxChartSources'
import { XlsxCourseTables } from '../../composition/XlsxCourseTables'
import { WorkspaceSessionHost } from './WorkspaceSessionHost'
import { WorkspaceGrid } from './WorkspaceGrid'
import { WorkbenchSessionPortalProvider } from '../../workbench/WorkbenchSessionPortal'
import { WorkspaceMediaSourceProvider } from '../workspaceMediaSourceContext'
import { ElementTextCardLayer } from '../../workbench/elementCards/ElementTextCards'
import { WorkbenchSurfaceContext, type WorkbenchSurface } from './WorkbenchSurface'
import { WorkspaceStart } from './WorkspaceStart'
import { usePptxPicker } from './usePptxPicker'
import type { StudioSection } from '../../workbench/studio/WorkflowStudio'
export type { LessonWorkspaceViewProps } from './lessonWorkspaceViewTypes'

export function LessonWorkspaceView(props: LessonWorkspaceViewProps) {
  const layout = useWorkbenchLayoutPrefs()
  const { state, tabs, actions } = props
  const studioReference = useRef<(() => string) | null>(null)
  const studioEdit = useRef<((instruction: string) => void) | null>(null)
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
    setStudioVisible(false)
    layout.setContentClosed(false)
    actions.setMobilePane('workbench')
  }
  const showChat = () => {
    layout.setContentClosed(true)
    actions.setMobilePane('chat')
  }
  const openStudio = (next: StudioSection) => {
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
  const pptx = usePptxPicker(file => {
    void actions.run(async () => { if (await actions.newCourseFromPptx(file)) showDocument() })
  })
  const surface: WorkbenchSurface = {
    mode, hasDocument, section, studioTabs, studioReference, studioEdit, canvasReference, studioHost, mountStudio, openStudio, closeStudio, showChat, showDocument,
    studioTitle, setStudioTitle, studioMenuHost, mountStudioMenu, inspectorHost, storyboardInspectorHost, boardInspectorHost,
    inspectorVisible,
    showInspector: () => { if (inspector) layout.setInspectorOpen(inspector, true) },
    toggleInspector: () => { if (inspector) layout.setInspectorOpen(inspector, !inspectorVisible) },
    assistantDock: layout.prefs.assistantDock,
    setAssistantDock: layout.setAssistantDock,
    expand, expanded, setExpanded,
    welcomeActions: <WorkspaceStart host={props} pickPptx={pptx.pick}
      openStudio={window.desktopAPI?.execution ? openStudio : undefined}
      revealFiles={() => { layout.setExplorerOpen(true); actions.setMobilePane('navigation') }} />,
  }
  const originals = useWorkspaceOriginalPlacement(state.workspace, props.workspaceFiles, mode === 'document' && tabs.isCourseActive)
  return <WorkspaceMediaSourceProvider directory={state.workspace} files={props.workspaceFiles} workbookTabs={tabs} placeOriginal={originals.placeOriginal}>
    {originals.dialog}
    <XlsxChartSourceTabs value={tabs.tabs}>
    <WorkbenchSessionPortalProvider><WorkbenchSurfaceContext.Provider value={surface}>
    <div className="lesson-workspace-shell" data-execution={true} data-surface={mode}>
      <WorkspaceChrome props={props} layout={layout} pickPptx={pptx.pick} />
      {pptx.element}
      {state.error && <div role="alert" className="lesson-workspace-error">{state.error}</div>}
      {state.importingCourse && <div role="status" className="lesson-workspace-import-status">正在导入 PPT… <button type="button" onClick={actions.cancelNewCourseFromPptx}>取消导入</button></div>}
      <WorkspaceGrid layout={layout} mobilePane={state.mobilePane} selectPane={actions.setMobilePane}
        inspectors={<>
          {studioTabs.includes('design') && <div className="studio studio-side-host" hidden={section !== 'design'} ref={mountInspector} />}
          {studioTabs.includes('storyboard') && <div className="studio studio-side-host" hidden={section !== 'storyboard'} ref={mountStoryboard} />}
          {studioTabs.includes('board') && <div className="studio studio-side-host" hidden={section !== 'board'} ref={mountBoard} />}
        </>}
        resources={<WorkspaceResources props={props} layout={layout} />}
        content={<XlsxCourseTables tabs={tabs.tabs} workspace={state.workspace}>
          <WorkspaceContentHost props={props} layout={layout} />
        </XlsxCourseTables>}
        assistant={<WorkspaceSessionHost props={props} />} />
      <ElementTextCardLayer />
    </div>
    </WorkbenchSurfaceContext.Provider></WorkbenchSessionPortalProvider>
    </XlsxChartSourceTabs>
  </WorkspaceMediaSourceProvider>
}
