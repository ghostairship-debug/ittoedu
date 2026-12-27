import { captureDocumentReference, captureSelection, workbenchSelection } from '../workbench/SelectionContextController'
import { prepareSendDocuments } from './prepareSendDocuments'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import { glxFocusReferences } from '../glx/glxAiFocus'
import { forwardRef, useEffect, useMemo, useRef, useImperativeHandle, useState, type ReactNode } from 'react'
import type { LessonWorkspace } from '../../shared/lessonWorkspace'
import { LessonWorkspaceShell, type LessonWorkspaceShellHandle, type LessonWorkspaceShellProps } from '../lessonWorkspace/LessonWorkspaceShell'
import { extractLessonMaterialOffice, importLessonMaterialPdf } from '../lessonMaterials/lessonMaterialPdfImport'
import { LessonMaterialBrowser } from '../lessonMaterials/LessonMaterialBrowser'
import type { LessonAuthoringMaterialSelection } from '../../shared/lessonAuthoring'
import { createDesktopDocumentPort } from './lessonDocumentPort'
import { ExecutionAssistant, type ExecutionAssistantHandle } from '../workbench/ExecutionAssistant'
import { WorkspaceRecoveryPanel } from '../workbench/WorkspaceRecoveryPanel'
import { DismissibleError } from '../ui/DismissibleError'
import type { DocumentHostAPI, SaveDirectoryContext } from '../../shared/workbench/desktop'

export interface LessonWorkspaceHostProps {
  onDirtyChange?(dirty: boolean): void
  onActiveDocumentChange?: LessonWorkspaceShellProps['onActiveDocumentChange']
  documents?: DocumentHostAPI
  onSaveDirectoryChange?(directory: SaveDirectoryContext | null): void
  toolbarExtras?: ReactNode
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
    const stopFallback = workbenchSelection.setFallback(async id => {
      if (!documents) throw new Error('文档服务尚未就绪')
      return documents.read(id)
    })
    const stopClosed = documents?.subscribe(event => { if (event.type === 'closed') workbenchSelection.closeDocument(event.documentId, event.epoch) })
    return () => { stopClosed?.(); stopFallback() }
  }, [documents])
  if (!api?.lesson || !api.workspaceFiles || !port) return <main>
    <DismissibleError message="工作台服务不可用，请重新打开应用。" />
    <button type="button" onClick={() => window.location.reload()}>重新载入工作台</button>
  </main>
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
  return <LessonWorkspaceShell ref={shell} {...props} onBeforeWorkspaceChange={async () => { await assistant.current?.preserveDraft() }} lessonOperation={api.lesson} workspaceFiles={api.workspaceFiles} documentPort={port}
    toolbarExtras={<>{props.toolbarExtras}<WorkspaceRecoveryPanel api={documents!} captureNavigationIdentity={() => shell.current?.captureNavigationIdentity() ?? ''}
      onRestored={id => shell.current?.focusDocument(id) ?? Promise.reject(new Error('文档视图尚未就绪'))} /></>}
    renderAssistant={api.execution ? (root, documentTarget, drainDocuments, lesson) => {
      const lessonKey = lesson ? lesson.identity.normalizedDirectory + ':' + lesson.identity.lessonId : null
      activeLessonKey.current = lessonKey
      return <ExecutionAssistant ref={assistant} root={root}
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
      onLocateDocument={async (id, replyTitle) => { await shell.current?.focusDocument(id, replyTitle) }}
      captureNavigationIdentity={() => shell.current?.captureNavigationIdentity() ?? ''}
      prepareSend={async (ids = [], officePaths = []) => {
        if (!await prepareSendDocuments(ids, {
        read: id => api.documents!.readHead?.(id) ?? api.documents!.read(id), drainDocuments,
        reportFailure: (error, context) => api.reportDiagnostic({ source: 'renderer',
          message: error instanceof Error ? error.message : '界面操作未完成', stack: error instanceof Error ? error.stack : undefined,
          details: context }),
        })) return false
        return !officePaths.length || Boolean(await shell.current?.prepareOfficeFiles(officePaths))
      }}
      captureDocuments={async (writable, prepare = true) => {
        const editor = documentTarget?.getEditor()
        if (editor) {
          const documentId = editor.session.documentId
          if (!documentId) throw new Error('文档会话尚未就绪')
          const manual = workbenchSelection.getManual(documentId)
          const htmlView = workbenchSelection.getHtmlFocus(documentId)
          const glxSelection = editor.glxSelection?.()
          const point = editor.glxPoint?.()
          const original = editor.glxOriginal?.()
          const pages = editor.glxSelectedPages?.() ?? []
          const focus = workbenchSelection.getGlxFocus(documentId)
          if (prepare && !await editor.session.drain()) throw new Error('当前输入尚未提交，请先完成输入或处理冲突')
          // Automatic references only display the already committed editor view.
          // Fetching the complete document on every host render copies large
          // HTML over IPC while switching or closing an unrelated tab.
          const snapshot = prepare ? await api.documents!.read(documentId) : editor.session.committedDocument
          if (!snapshot) return []
          if (!snapshot.model.resources.glx) return [captureDocumentReference(snapshot, writable, manual, htmlView)]
          if (focus) return glxFocusReferences(editor.glxProject?.() ?? modelToProjectData(snapshot.model),
            captureDocumentReference(snapshot, writable, null), focus, glxSelection)
          // The front GLX editor owns its selection, even when no page is in view.
          // An old canvas observation cannot replace a foreground original.
          const reference = captureDocumentReference(snapshot, writable, original
            ? captureSelection(snapshot, [{ kind: 'source-asset', path: original }], original) : null)
          if (pages.length > 1 && !original) return pages.map(pageId => ({ ...reference, glxSelection: { pageId, blockIds: [] } }))
          if (!original) reference.glxSelection = glxSelection
          if (!original && point && point.surfaceId === glxSelection?.pageId && point.revision === snapshot.revision)
            reference.canvasPoint = { ...point, stateId: point.stateId ?? null, epoch: snapshot.epoch }
          if (!original && !glxSelection) reference.displayLabel = '全作'
          return [reference]
        }
        return []
      }} />
    } : undefined}
    renderMaterial={(filename, lesson) => material(filename, lesson)} renderMaterials={lesson => material(undefined, lesson)} />
})
