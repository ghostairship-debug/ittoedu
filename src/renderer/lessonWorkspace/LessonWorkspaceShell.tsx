import type { WorkspaceFilesAPI } from '../../shared/workbench/workspaceFiles'
import type { MediaFileDraftInput } from '../../shared/workbench/mediaFiles'
import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import type { LessonDesktopRequest, LessonDesktopResult } from '../../shared/lessonDesktopContract'
import type { LessonWorkspace } from '../../shared/lessonWorkspace'
import { sameWorkspacePath } from '../../shared/workspaceIdentity'
import type { RecoverableDocumentFilePort } from '../documentFiles/documentFileSession'
import type { SaveDirectoryContext } from '../../shared/workbench/desktop'
import { useDocumentTabsController, type ActiveDocumentTarget, type LessonFileTab } from './controller/useDocumentTabsController'
import { useLessonWorkspaceController } from './controller/useLessonWorkspaceController'
import { LessonWorkspaceView } from './view/LessonWorkspaceView'
import './lessonWorkspaceShell.css'

export interface LessonWorkspaceShellProps {
  workspaceFiles?: WorkspaceFilesAPI
  lessonOperation(request: LessonDesktopRequest): Promise<LessonDesktopResult>
  documentPort: RecoverableDocumentFilePort
  onBeforeWorkspaceChange?(): Promise<void>
  renderAssistant?(root: string | null, documentTarget: ActiveDocumentTarget | undefined, drainDocuments: (documentIds?: readonly string[]) => Promise<boolean>, lesson: LessonWorkspace | null): ReactNode
  renderMaterial?(path: string, lesson: LessonWorkspace | null): ReactNode
  renderMaterials?(lesson: LessonWorkspace): ReactNode
  onDirtyChange?(dirty: boolean): void
  /** The file shown in the content area, which names the window. */
  onActiveDocumentChange?(active: { kind: LessonFileTab['kind']; name: string } | null): void
  onSaveDirectoryChange?(directory: SaveDirectoryContext | null): void
  toolbarExtras?: ReactNode
}

export interface LessonWorkspaceShellHandle {
  /** Stable getter identity belongs to this mounted shell; its value reads existing navigation owners. */
  captureNavigationIdentity(): string
  cancelNavigation(): void
  captureMediaDrafts(source: string, kind: 'file' | 'directory'): MediaFileDraftInput[]
  flushAll(): Promise<boolean>
  prepareOfficeFiles(paths: readonly string[]): Promise<boolean>
  saveActiveDocument(): Promise<'document' | 'none'>
  closeAll(): Promise<boolean>
  preserveAll(mode?: 'save' | 'preserve', documentIds?: readonly string[], canFinalize?: () => boolean): Promise<boolean>
  hasDirtyInputs(documentIds?: readonly string[]): boolean
  suspendForClose(documentIds?: readonly string[], phase?: 'final' | 'office'): void
  resumeAfterCloseCancelled(documentIds?: readonly string[]): void
  openFile(path: string): Promise<void>
  focusDocument(documentId: string, replyTitle?: string): Promise<void | boolean>
}

/** Composition and lifecycle bridge for the lesson workspace. Rendering and local writers live in dedicated modules. */
export const LessonWorkspaceShell = forwardRef<LessonWorkspaceShellHandle, LessonWorkspaceShellProps>(function LessonWorkspaceShell(props, ref) {
  const tabs = useDocumentTabsController({ documentPort: props.documentPort })
  const workspace = useLessonWorkspaceController({ lessonOperation: props.lessonOperation, onBeforeWorkspaceChange: props.onBeforeWorkspaceChange, tabs })
  const mountIdentity = useId()
  const revealActiveTab = useRef<(() => void) | null>(null)
  const captureNavigationIdentity = useRef(() => JSON.stringify([mountIdentity, workspace.actions.captureNavigationIdentity(), tabs.captureNavigationIdentity()]))
  const shownWorkspace = useRef(workspace.state.workspace)
  useLayoutEffect(() => {
    if (shownWorkspace.current === workspace.state.workspace) return
    shownWorkspace.current = workspace.state.workspace
    props.onSaveDirectoryChange?.(null)
  }, [workspace.state.workspace, props.onSaveDirectoryChange])
  const dirty = tabs.tabs.some(tab => tab.dirty)
  useEffect(() => { props.onDirtyChange?.(dirty) }, [dirty, props.onDirtyChange])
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
    openFile: async path => {
      // Reopening the current tab won't change its ID, even if chat or Studio is covering it.
      // Other requests must wait for a successful foreground navigation.
      if (tabs.tabs.some(tab => tab.id === tabs.activeTab && sameWorkspacePath(tab.path, path))) revealActiveTab.current?.()
      await workspace.actions.openFile({ path, name: path.split(/[\\/]/).pop() ?? path, kind: 'file' })
    },
    focusDocument: tabs.focusDocument,
  }), [tabs, workspace.actions, workspace.state.lesson])
  return <LessonWorkspaceView state={workspace.state} actions={workspace.actions} operation={props.lessonOperation} workspaceFiles={props.workspaceFiles} documentPort={props.documentPort} tabs={tabs} onSaveDirectoryChange={props.onSaveDirectoryChange}
    toolbarExtras={props.toolbarExtras} onActiveDocumentChange={props.onActiveDocumentChange} revealActiveTab={revealActiveTab}
    renderAssistant={props.renderAssistant} renderMaterial={props.renderMaterial} renderMaterials={props.renderMaterials} />
})
