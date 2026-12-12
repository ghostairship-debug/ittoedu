import type { WorkspaceFilesAPI } from '../../shared/workbench/workspaceFiles'
import type { MediaFileDraftInput } from '../../shared/workbench/mediaFiles'
import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import type { LessonDesktopRequest, LessonDesktopResult } from '../../shared/lessonDesktopContract'
import type { LessonWorkspace } from '../../shared/lessonWorkspace'
import type { RecoverableDocumentFilePort } from '../documentFiles/documentFileSession'
import type { SaveDirectoryContext } from '../../shared/workbench/desktop'
import { useDocumentTabsController, type CourseDocumentsPort, type ActiveDocumentTarget, type LessonFileTab } from './controller/useDocumentTabsController'
import { useLessonWorkspaceController } from './controller/useLessonWorkspaceController'
import { LessonWorkspaceView } from './view/LessonWorkspaceView'
import './lessonWorkspaceShell.css'

export interface LessonWorkspaceShellProps {
  workspaceFiles?: WorkspaceFilesAPI
  courseDocuments?: CourseDocumentsPort
  lessonOperation(request: LessonDesktopRequest): Promise<LessonDesktopResult>
  documentPort: RecoverableDocumentFilePort
  projectPath: string | null
  onBeforeWorkspaceChange?(): Promise<void>
  onOpenProject(path: string, foreground?: () => boolean, isInWorkspace?: () => boolean): Promise<boolean>
  onNewProject(foreground?: () => boolean): Promise<boolean>
  /** Content import creates an untitled course when no course is open. */
  onNewProjectFromPptx?(file: { name: string; bytes: Uint8Array }, signal?: AbortSignal, foreground?: () => boolean): Promise<boolean>
  renderAssistant?(root: string | null, documentTarget: ActiveDocumentTarget | undefined, isCourse: boolean, drainDocuments: (documentIds?: readonly string[]) => Promise<boolean>, lesson: LessonWorkspace | null): ReactNode
  renderMaterial?(path: string, lesson: LessonWorkspace | null): ReactNode
  renderMaterials?(lesson: LessonWorkspace): ReactNode
  onDirtyChange?(dirty: boolean): void
  /** The file shown in the content area, which names the window. */
  onActiveDocumentChange?(active: { kind: LessonFileTab['kind']; name: string } | null): void
  onSaveDirectoryChange?(directory: SaveDirectoryContext | null): void
  onImportHtml?(directory?: SaveDirectoryContext, sourceEntryId?: string): void
  onImportFlow?: import('../../shared/workbench/flowImportDesktop').FlowImportHandler
  toolbarExtras?: ReactNode
  children: ReactNode
}

export interface LessonWorkspaceShellHandle {
  /** Stable getter identity belongs to this mounted shell; its value reads existing navigation owners. */
  captureNavigationIdentity(): string
  cancelNavigation(): void
  captureMediaDrafts(source: string, kind: 'file' | 'directory'): MediaFileDraftInput[]
  flushAll(): Promise<boolean>
  prepareOfficeFiles(paths: readonly string[]): Promise<boolean>
  saveActiveDocument(): Promise<'course' | 'document' | 'none'>
  closeAll(): Promise<boolean>
  preserveAll(mode?: 'save' | 'preserve', documentIds?: readonly string[], canFinalize?: () => boolean): Promise<boolean>
  hasDirtyInputs(documentIds?: readonly string[]): boolean
  suspendForClose(documentIds?: readonly string[], phase?: 'final' | 'office'): void
  resumeAfterCloseCancelled(documentIds?: readonly string[]): void
  openFile(path: string): Promise<void>
  focusDocument(documentId: string): Promise<void | boolean>
  detachLesson(foreground?: () => boolean): void
  showProject(foreground?: () => boolean): void
}

/** Composition and lifecycle bridge for the lesson workspace. Rendering and local writers live in dedicated modules. */
export const LessonWorkspaceShell = forwardRef<LessonWorkspaceShellHandle, LessonWorkspaceShellProps>(function LessonWorkspaceShell(props, ref) {
  const tabs = useDocumentTabsController({ documentPort: props.documentPort, courseDocuments: props.courseDocuments })
  const workspace = useLessonWorkspaceController({ lessonOperation: props.lessonOperation, projectPath: props.projectPath, onOpenProject: props.onOpenProject, onNewProject: props.onNewProject, onNewProjectFromPptx: props.onNewProjectFromPptx, onBeforeWorkspaceChange: props.onBeforeWorkspaceChange, tabs })
  const mountIdentity = useId()
  const captureNavigationIdentity = useRef(() => JSON.stringify([mountIdentity, workspace.actions.captureNavigationIdentity(), tabs.captureNavigationIdentity()]))
  const shownWorkspace = useRef(workspace.state.workspace)
  useLayoutEffect(() => {
    if (shownWorkspace.current === workspace.state.workspace) return
    shownWorkspace.current = workspace.state.workspace
    props.onSaveDirectoryChange?.(null)
  }, [workspace.state.workspace, props.onSaveDirectoryChange])
  const dirty = tabs.tabs.some(tab => tab.dirty)
  useEffect(() => { props.onDirtyChange?.(dirty) }, [dirty, props.onDirtyChange])
  const activeTab = tabs.tabs.find(tab => tab.id === tabs.activeTab)
  const activeKind = activeTab?.kind, activeName = activeTab?.name
  useEffect(() => { props.onActiveDocumentChange?.(activeKind && activeName ? { kind: activeKind, name: activeName } : null) }, [activeKind, activeName, props.onActiveDocumentChange])
  useImperativeHandle(ref, () => ({
    captureNavigationIdentity: captureNavigationIdentity.current,
    cancelNavigation: tabs.cancelNavigation,
    captureMediaDrafts: tabs.captureMediaDrafts,
    flushAll: tabs.flushAll,
    prepareOfficeFiles: tabs.prepareOfficeFiles,
    saveActiveDocument: tabs.saveActiveDocument,
    closeAll: tabs.closeAll,
    preserveAll: tabs.preserveAll,
    hasDirtyInputs: tabs.hasDirtyInputs,
    suspendForClose: tabs.suspendForClose,
    resumeAfterCloseCancelled: tabs.resumeAfterCloseCancelled,
    openFile: async path => workspace.actions.openFile({ path, name: path.split(/[\\/]/).pop() ?? path, kind: 'file' }),
    focusDocument: tabs.focusDocument,
    detachLesson: workspace.actions.detachLesson,
    showProject: workspace.actions.showProject,
  }), [tabs, workspace.actions, workspace.state.lesson])
  return <LessonWorkspaceView state={workspace.state} actions={workspace.actions} operation={props.lessonOperation} workspaceFiles={props.workspaceFiles} documentPort={props.documentPort} tabs={tabs} projectPath={props.projectPath} onSaveDirectoryChange={props.onSaveDirectoryChange} onImportHtml={props.onImportHtml} onImportFlow={props.onImportFlow}
    toolbarExtras={props.toolbarExtras}
    renderAssistant={props.renderAssistant} renderMaterial={props.renderMaterial} renderMaterials={props.renderMaterials}>{props.children}</LessonWorkspaceView>
})
