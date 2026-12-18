import { CourseEditorChromeContext } from '../documents/CourseEditorChromeContext'
import { captureDocumentReference, workbenchSelection } from '../workbench/SelectionContextController'
import { prepareSendDocuments } from './prepareSendDocuments'
import type { CourseDocumentsPort } from '../lessonWorkspace/controller/useDocumentTabsController'
import { forwardRef, useEffect, useMemo, useRef, useImperativeHandle, useState, type ReactNode } from 'react'
import type { LessonWorkspace } from '../../shared/lessonWorkspace'
import { LessonWorkspaceShell, type LessonWorkspaceShellHandle } from '../lessonWorkspace/LessonWorkspaceShell'
import { extractLessonMaterialOffice, importLessonMaterialPdf } from '../lessonMaterials/lessonMaterialPdfImport'
import { LessonMaterialBrowser } from '../lessonMaterials/LessonMaterialBrowser'
import type { LessonAuthoringMaterialSelection } from '../../shared/lessonAuthoring'
import { createDesktopDocumentPort } from './lessonDocumentPort'
import { ExecutionAssistant, type ExecutionAssistantHandle } from '../workbench/ExecutionAssistant'
import { WorkspaceRecoveryPanel } from '../workbench/WorkspaceRecoveryPanel'
import type { ExecutionDocumentReference } from '../../shared/workbench/executionDesktop'
import type { DocumentHostAPI, SaveDirectoryContext } from '../../shared/workbench/desktop'

export interface LessonWorkspaceHostProps {
  courseDocuments?: CourseDocumentsPort
  projectPath: string | null
  captureCourseDocument?(writable: boolean, prepare?: boolean): Promise<ExecutionDocumentReference[]>
  prepareCourseDocuments?(documentIds?: readonly string[]): Promise<void>
  onOpenProject(path: string, foreground?: () => boolean, isInWorkspace?: () => boolean): Promise<boolean>
  onNewProject(foreground?: () => boolean): Promise<boolean>
  onNewProjectFromPptx?(file: { name: string; bytes: Uint8Array }, signal?: AbortSignal, foreground?: () => boolean): Promise<boolean>
  onDirtyChange?(dirty: boolean): void
  onActiveDocumentChange?(active: { kind: 'document' | 'material' | 'course'; name: string } | null): void
  documents?: DocumentHostAPI
  onSaveDirectoryChange?(directory: SaveDirectoryContext | null): void
  onImportHtml?(directory: SaveDirectoryContext, sourceEntryId?: string): void
  onImportFlow?: import('../../shared/workbench/flowImportDesktop').FlowImportHandler
  toolbarExtras?: ReactNode
  children: ReactNode
}
export const LessonWorkspaceHost = forwardRef<LessonWorkspaceShellHandle, LessonWorkspaceHostProps>(function LessonWorkspaceHost(props, ref) {
  const shell = useRef<LessonWorkspaceShellHandle>(null)
  const assistant = useRef<ExecutionAssistantHandle>(null)
  useImperativeHandle(ref, () => ({
    captureNavigationIdentity: () => shell.current?.captureNavigationIdentity() ?? '',
    cancelNavigation: () => shell.current?.cancelNavigation(),
    captureMediaDrafts: (source, kind) => {
      if (!shell.current) throw new Error('文档视图尚未就绪')
      return shell.current.captureMediaDrafts(source, kind)
    },
    showProject: foreground => shell.current?.showProject(foreground),
    detachLesson: foreground => shell.current?.detachLesson(foreground),
    flushAll: () => shell.current?.flushAll() ?? Promise.resolve(true),
    prepareOfficeFiles: paths => shell.current?.prepareOfficeFiles(paths) ?? Promise.resolve(false),
    saveActiveDocument: () => shell.current?.saveActiveDocument() ?? Promise.resolve('none'),
    closeAll: () => shell.current?.closeAll() ?? Promise.resolve(true),
    preserveAll: async (mode, documentIds, canFinalize) => {
      if (!documentIds) await assistant.current?.preserveDraft()
      return shell.current?.preserveAll(mode, documentIds, canFinalize) ?? true
    },
    hasDirtyInputs: documentIds => shell.current?.hasDirtyInputs(documentIds) ?? false,
    suspendForClose: (ids, phase) => shell.current?.suspendForClose(ids, phase),
    resumeAfterCloseCancelled: ids => shell.current?.resumeAfterCloseCancelled(ids),
    openFile: path => shell.current?.openFile(path) ?? Promise.resolve(),
    focusDocument: id => shell.current?.focusDocument(id) ?? Promise.resolve(),
  }), [])
  const [selections, setSelections] = useState<Record<string, LessonAuthoringMaterialSelection[]>>({})
  const selectionsRef = useRef(selections); selectionsRef.current = selections
  const activeLessonKey = useRef<string | null>(null)
  const api = window.desktopAPI
  useEffect(() => api?.onRequestFocusDocument?.(id => {
    void shell.current?.focusDocument(id).catch(error => { void api.reportDiagnostic({ source: 'renderer', message: error instanceof Error ? error.message : '无法定位保留的文档' }) })
  }), [api])
  const documents = props.documents ?? api?.documents
  const port = useMemo(() => api?.lessonFiles && documents ? createDesktopDocumentPort(api.lessonFiles, documents) : null, [api?.lessonFiles, documents])
  useEffect(() => {
    const flushInput = async (id: string) => {
      if (props.courseDocuments?.documents.some(document => document.documentId === id)) await props.prepareCourseDocuments?.([id])
      if (!api?.documents) throw new Error('文档服务尚未就绪')
    }
    const stopFallback = workbenchSelection.setFallback(async id => { await flushInput(id); return api!.documents!.read(id) })
    const stopClosed = documents?.subscribe(event => { if (event.type === 'closed') workbenchSelection.closeDocument(event.documentId, event.epoch) })
    return () => { stopClosed?.(); stopFallback() }
  }, [api?.documents, documents, props.courseDocuments?.documents, props.prepareCourseDocuments])
  if (!api?.lesson || !api.workspaceFiles || !port) return <CourseEditorChromeContext.Provider
    value={{ documentId: props.courseDocuments?.activeDocumentId ?? null }}>
    <p role="alert">工作台服务不可用，请重新打开应用。</p>
    {props.children}
  </CourseEditorChromeContext.Provider>
  const material = (sourcePath: string | undefined, lesson: LessonWorkspace | null) => {
    const service = api.lessonMaterials
    if (!lesson || !service) return <p>请先打开课例，再添加或读取材料。</p>
    const target = { lessonId: lesson.identity.lessonId, rootPath: lesson.identity.normalizedDirectory }
    const key = lesson.identity.normalizedDirectory + ':' + lesson.identity.lessonId
    return <LessonMaterialBrowser targetKey={JSON.stringify(target)} selections={selections[key] ?? []}
      onSelect={(record, fragmentIds) => setSelections(current => ({ ...current, [key]: [...(current[key] ?? []).filter(item => item.id !== record.id), ...(fragmentIds.length ? [{ id: record.id, extractionVersion: record.extractionVersion, fragmentIds }] : [])] }))}
      selectSource={() => service.selectSource(sourcePath ? { path: sourcePath } : undefined)}
      importPdf={(input, options) => importLessonMaterialPdf(service, target, input, options)}
      extractOffice={(input, options) => extractLessonMaterialOffice(service, input, options)}
      list={() => service.list(target)} importMaterial={input => service.importMaterial(target, input)} read={input => service.read(target, input)} />
  }
  return <><LessonWorkspaceShell ref={shell} {...props} onBeforeWorkspaceChange={async () => { await assistant.current?.preserveDraft() }} lessonOperation={api.lesson} workspaceFiles={api.workspaceFiles} documentPort={port}
    toolbarExtras={<>{props.toolbarExtras}<WorkspaceRecoveryPanel api={documents!} captureNavigationIdentity={() => shell.current?.captureNavigationIdentity() ?? ''}
      onRestored={id => shell.current?.focusDocument(id) ?? Promise.reject(new Error('文档视图尚未就绪'))} /></>}
    renderAssistant={(root, documentTarget, isCourse, drainDocuments, lesson) => {
      const lessonKey = lesson ? lesson.identity.normalizedDirectory + ':' + lesson.identity.lessonId : null
      activeLessonKey.current = lessonKey
      return api.execution ? <ExecutionAssistant ref={assistant} root={root}
      captureMaterials={async () => {
        if (!lesson || !lessonKey || !api.lessonMaterials) return undefined
        const chosen = structuredClone(selectionsRef.current[lessonKey] ?? [])
        if (!chosen.length) return undefined
        const target = { lessonId: lesson.identity.lessonId, rootPath: lesson.identity.normalizedDirectory }
        const { records } = await api.lessonMaterials.list(target)
        if (activeLessonKey.current !== lessonKey) throw new Error('课例已切换，请在当前课例重新发送。')
        for (const choice of chosen) {
          const record = records.find(item => item.id === choice.id)
          if (!record || record.extractionVersion !== choice.extractionVersion
            || choice.fragmentIds.some(id => !record.fragments.some(fragment => fragment.id === id)))
            throw new Error('所选材料已更新或不可读取，请刷新材料并重新选择片段后发送。')
        }
        return { target, selections: chosen }
      }}
      onLocateDocument={async id => { await shell.current?.focusDocument(id) }}
      captureNavigationIdentity={() => shell.current?.captureNavigationIdentity() ?? ''}
      prepareSend={async (ids = [], officePaths = []) => {
        if (!await prepareSendDocuments(ids, {
        read: id => api.documents!.read(id), drainDocuments, prepareCourses: props.prepareCourseDocuments,
        reportFailure: (error, context) => api.reportDiagnostic({ source: 'renderer',
          message: error instanceof Error ? error.message : '界面操作未完成', stack: error instanceof Error ? error.stack : undefined,
          details: context }),
        })) return false
        return !officePaths.length || Boolean(await shell.current?.prepareOfficeFiles(officePaths))
      }}
      captureDocuments={async (writable, prepare = true) => {
        const editor = documentTarget?.getEditor()
        if (editor) {
          if (prepare && !await editor.session.drain()) throw new Error('当前输入尚未提交，请先完成输入或处理冲突')
          const documentId = editor.session.documentId
          if (!documentId) throw new Error('文档会话尚未就绪')
          // Automatic references only display the already committed editor view.
          // Fetching the complete document on every host render copies large
          // HTML over IPC while switching or closing an unrelated tab.
          const snapshot = prepare ? await api.documents!.read(documentId) : editor.session.committedDocument
          if (!snapshot) return []
          return [captureDocumentReference(snapshot, writable)]
        }
        return isCourse ? props.captureCourseDocument?.(writable, prepare) ?? [] : []
      }} /> : <p role="alert">创作助手服务不可用，请重新打开应用。</p>
    }}
    renderMaterial={(filename, lesson) => material(filename, lesson)} renderMaterials={lesson => material(undefined, lesson)} />
  </>
})
