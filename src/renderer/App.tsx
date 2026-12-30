import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { APP_NAME } from '../shared/constants'
import type { DocumentHostAPI, SaveDirectoryContext } from '../shared/workbench/desktop'
import { LessonWorkspaceHost } from './app/LessonWorkspaceHost'
import type { LessonWorkspaceShellHandle } from './lessonWorkspace/LessonWorkspaceShell'
import { workbenchSelection } from './workbench/SelectionContextController'
import { elementCards } from './workbench/elementCards/elementCardController'

export default function App() {
  const lessonShell = useRef<LessonWorkspaceShellHandle>(null)
  const [lessonDirty, setLessonDirty] = useState(false)
  const [error, setError] = useState('')
  const report = (e: unknown) => setError(e instanceof Error ? e.message : '操作未完成，请保留当前输入。')
  useEffect(() => {
    document.title = APP_NAME
    window.__COURSEWARE_EDITOR_DIRTY__ = lessonDirty
    void window.desktopAPI?.setDirtyState(lessonDirty).catch(report)
  }, [lessonDirty])
  const openingLaunchFiles = useRef(false)
  useEffect(() => {
    const api = window.desktopAPI
    if (!api?.launchFiles) return
    const open = async () => {
      if (openingLaunchFiles.current) return
      openingLaunchFiles.current = true
      try {
        for (;;) {
          const requests = await api.launchFiles!({ type: 'list' })
          if (!requests.length || !lessonShell.current) break
          for (const request of requests) {
            try { await lessonShell.current.openFile(request.path) }
            catch (error) { setError(`无法打开 ${request.path}：${error instanceof Error ? error.message : String(error)}`) }
            await api.launchFiles!({ type: 'ack', id: request.id })
          }
        }
      } finally { openingLaunchFiles.current = false }
    }
    const start = () => { void open().catch(error => setError(error instanceof Error ? error.message : '启动文件暂时无法打开')) }
    const stop = api.onLaunchFilesChanged?.(start)
    start(); return () => stop?.()
  }, [])
  const saveDirectory = useRef<SaveDirectoryContext | null>(null)
  const rawDocuments = window.desktopAPI?.documents
  const documentsWithSaveDirectory = useMemo<DocumentHostAPI | null>(() => rawDocuments ? {
    ...rawDocuments,
    saveWithDialog: (documentId, saveAs, suggestedDirectory) => rawDocuments.saveWithDialog(documentId, saveAs, suggestedDirectory ?? saveDirectory.current ?? undefined),
    closeWithDialog: (documentId, suggestedDirectory, discardOnly) =>
      rawDocuments.closeWithDialog(documentId, suggestedDirectory ?? saveDirectory.current ?? undefined, discardOnly),
  } : null, [rawDocuments])
  const setSaveDirectory = useCallback((directory: SaveDirectoryContext | null) => { saveDirectory.current = directory }, [])

  // Main owns the final save/discard. Wait for every affected editor, including
  // pending Office and assistant input, before reporting that it may proceed.
  const preparing = useRef(new Map<string, symbol>())
  useEffect(() => {
    const api = window.desktopAPI
    if (!api) return
    const prepare = async (mode: 'save' | 'preserve', ids?: readonly string[], finalize = false) => {
      const shell = lessonShell.current
      if (!shell) return { ready: false, dirty: true }
      const key = JSON.stringify(ids ?? null), attempt = Symbol()
      preparing.current.set(key, attempt)
      const current = () => preparing.current.get(key) === attempt && lessonShell.current === shell
      if (!ids) shell.suspendForClose(undefined, 'office')
      try {
        if (!ids && !finalize) await elementCards.flushDrafts()
        // Cards remain editable while the document inputs settle. Main recovers
        // their unsent drafts from the conversations once the document closes.
        const prepared = current() && await shell.preserveAll(mode, ids, finalize ? current : undefined)
        if (prepared && finalize && current()) await elementCards.flushDrafts(ids)
        const ready = prepared && current()
        return { ready, dirty: shell.hasDirtyInputs(ids),
          ...(ready && saveDirectory.current ? { suggestedDirectory: saveDirectory.current } : {}) }
      } catch (error) {
        report(error)
        return { ready: false, dirty: true }
      } finally {
        if (current()) preparing.current.delete(key)
      }
    }
    const stops = [
      api.onRequestSave?.(() => { void lessonShell.current?.saveActiveDocument().catch(report) }),
      api.onRequestSaveAndClose?.((ids, finalize) => prepare('save', ids, finalize)),
      api.onRequestPreserveAndClose?.((ids, finalize) => prepare('preserve', ids, finalize)),
      api.onRequestDiscardAndClose?.(async ids => {
        if (!lessonShell.current) return false
        lessonShell.current.suspendForClose(ids)
        // A window discard applies to documents. Keep independent AI card input.
        // A scoped discard is the explicit escape from a failed tab input.
        if (!ids) {
          try { await elementCards.flushDrafts() }
          catch (error) { report(error); return false }
        }
        return true
      }),
      api.onRequestResumeClose?.(ids => {
        if (ids) preparing.current.delete(JSON.stringify(ids))
        else preparing.current.clear()
        lessonShell.current?.resumeAfterCloseCancelled(ids)
      }),
      api.onRequestPrepareDocumentInput?.(id => workbenchSelection.flushInput(id)),
      api.onRequestCaptureMediaCopy?.((source, kind) => {
        if (!lessonShell.current) throw new Error('文件编辑界面尚未就绪，当前媒体稿未确认')
        return lessonShell.current.captureMediaDrafts(source, kind)
      }),
      api.onRequestRenderOffice?.(async ({ snapshot, view }) => {
        const { buildEmbeddedOfficeHtml } = await import('./composition/officePreview')
        return buildEmbeddedOfficeHtml(snapshot, view)
      }),
    ]
    return () => { for (const stop of stops) stop?.() }
  }, [])
  return <>
    <LessonWorkspaceHost ref={lessonShell} documents={documentsWithSaveDirectory ?? undefined}
      onSaveDirectoryChange={setSaveDirectory} onDirtyChange={setLessonDirty} />
    {error && <div role="alert" className="workspace-host-error">{error}
      <button type="button" onClick={() => setError('')}>关闭</button></div>}
  </>
}
