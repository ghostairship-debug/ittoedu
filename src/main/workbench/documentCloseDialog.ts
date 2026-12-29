import { randomUUID } from 'node:crypto'
import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '../../shared/ipcTypes'
import { saveDirectoryContextSchema } from '../../shared/workbench/desktop'
import type { DocumentHostService } from './DocumentHostService'
import { closeDocumentFlow } from './documentCloseFlow'
import { saveDocumentWithDialog } from './documentSaveDialog'
import type { SaveDirectoryContext } from '../../shared/workbench/desktop'
import { executionDesktopService } from './execution/ExecutionDesktopService'

const pending = new Map<string, Promise<boolean>>()
export function closeDocumentWithDialog(window: BrowserWindow, documents: DocumentHostService, documentId: string, suggestedDirectory?: SaveDirectoryContext, discardOnly = false): Promise<boolean> {
  const existing = pending.get(documentId)
  if (existing) return existing
  const operation = (async () => {
    const execution = await executionDesktopService()
    const hasTaskReferences = () => execution.hasDocumentTaskReferences(documentId)
    let closed = false
    let rendererDirty = false
    const controller = new AbortController()
    try { closed = await closeDocumentFlow({
      discardOnly,
      prepareRenderer: async (mode, finalizeInputs) => {
        let waitingDecision: Promise<boolean> | undefined
        const result = await requestRendererBeforeClose(window, mode, controller.signal, () => {
          if (closed || controller.signal.aborted || window.isDestroyed()) return
          waitingDecision = dialog.showMessageBox(window, { type: 'info', title: '正在保全编辑输入',
            message: '正在等待编辑界面完成输入保全。', detail: '可以继续等待，或取消本次关闭以继续编辑；当前输入会保留。',
            buttons: ['继续等待', '取消关闭'], defaultId: 0, cancelId: 1, noLink: true,
          }).then(result => {
            if (result.response === 1) { controller.abort(); return false }
            return !controller.signal.aborted
          }).catch(() => { controller.abort(); return false })
        }, [documentId], finalizeInputs)
        if (waitingDecision && !await waitingDecision || controller.signal.aborted) return false
        if (result.suggestedDirectory) suggestedDirectory = result.suggestedDirectory
        rendererDirty = result.dirty
        return result.ready
      },
      rendererDirty: () => rendererDirty,
      read: () => documents.registry.get(documentId).drainIdentity(),
      hasTaskReferences,
      chooseDirty: async snapshot => {
        const name = snapshot.binding.kind === 'file' ? snapshot.binding.path : snapshot.binding.suggestedName
        if (discardOnly) {
          const result = await dialog.showMessageBox(window, { type: 'warning', title: '放弃未保存更改',
            message: `放弃“${name}”的未保存更改并关闭？`, detail: '包括尚未确认的输入；磁盘原文件不会删除，已完成的保存不会回退。',
            buttons: ['放弃未保存更改并关闭', '取消'], defaultId: 1, cancelId: 1, noLink: true })
          return result.response === 0 ? 'discard' : 'cancel'
        }
        const result = await dialog.showMessageBox(window, { type: 'question', title: '保存文档更改', message: `关闭前保存“${name}”的更改？`,
          buttons: ['保存并关闭', '放弃未保存更改', '取消'], defaultId: 0, cancelId: 2, noLink: true })
        return result.response === 0 ? 'save' : result.response === 1 ? 'discard' : 'cancel'
      },
      save: () => saveDocumentWithDialog(window, documents, documentId, false, suggestedDirectory),
      closeIfIdle: (snapshot, discardDirty) => documents.closeIdleDocument(documentId, snapshot, discardDirty, hasTaskReferences),
    }); return closed }
    finally {
      controller.abort()
      if (!closed && !window.isDestroyed()) window.webContents.send(IPC_CHANNELS.requestResumeClose, [documentId])
    }
  })()
  pending.set(documentId, operation)
  void operation.finally(() => { if (pending.get(documentId) === operation) pending.delete(documentId) }).catch(() => undefined)
  return operation
}

export function requestRendererBeforeClose(window: BrowserWindow, mode: 'save' | 'preserve' | 'discard', signal: AbortSignal, onWaiting?: () => void, documentIds?: readonly string[], finalizeInputs = false): Promise<{ ready: boolean; dirty: boolean; suggestedDirectory?: SaveDirectoryContext }> {
  const requestId = randomUUID()
  const resultChannel = mode === 'discard' ? IPC_CHANNELS.discardAndCloseResult : mode === 'save' ? IPC_CHANNELS.saveAndCloseResult : IPC_CHANNELS.preserveAndCloseResult
  const requestChannel = mode === 'discard' ? IPC_CHANNELS.requestDiscardAndClose : mode === 'save' ? IPC_CHANNELS.requestSaveAndClose : IPC_CHANNELS.requestPreserveAndClose
  return new Promise((resolve) => {
    let settled = false
    // This is an offered recovery choice, not a timeout or automatic discard.
    const waiting = setTimeout(() => { if (!settled) onWaiting?.() }, 3_000)
    const finish = (ready: boolean, suggestedDirectory?: SaveDirectoryContext, dirty = false) => {
      if (settled) return
      settled = true
      clearTimeout(waiting)
      signal.removeEventListener('abort', onClosed)
      ipcMain.removeListener(resultChannel, onResult)
      window.removeListener('closed', onClosed)
      window.webContents.removeListener('render-process-gone', onClosed)
      window.webContents.removeListener('did-start-navigation', onNavigation)
      resolve({ ready, dirty, ...(suggestedDirectory ? { suggestedDirectory } : {}) })
    }
    const onResult = (
      event: Electron.IpcMainEvent,
      receivedRequestId: unknown,
      saved: unknown,
      directory: unknown,
      dirty: unknown,
    ) => {
      if (event.sender !== window.webContents || receivedRequestId !== requestId) return
      if (directory === undefined) { finish(saved === true, undefined, dirty === true); return }
      const parsed = saveDirectoryContextSchema.safeParse(directory)
      if (!parsed.success) { finish(false); return }
      finish(saved === true, parsed.data, dirty === true)
    }
    const onClosed = () => finish(false)
    const onNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean }) => { if (details.isMainFrame && !details.isSameDocument) finish(false) }
    signal.addEventListener('abort', onClosed, { once: true })
    if (signal.aborted) { finish(false); return }
    ipcMain.on(resultChannel, onResult)
    window.once('closed', onClosed)
    window.webContents.once('render-process-gone', onClosed)
    window.webContents.on('did-start-navigation', onNavigation)
    try {
      window.webContents.send(requestChannel, requestId, documentIds, finalizeInputs)
    } catch (error) {
      console.error('发送关闭前保存请求失败', error)
      finish(false)
    }
  })
}
