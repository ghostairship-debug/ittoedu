import { nativeProjectFilename } from '../../shared/nativeProjectFile'
import { nativeProjectSaveSelection } from '../nativeProjectSaveSelection'
import { app, dialog, type BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { SaveDirectoryContext } from '../../shared/workbench/desktop'
import type { DocumentHostService } from './DocumentHostService'
import { operateWorkspaceFiles } from './workspaceFilesDesktopService'

/** Shared by explicit Save/Save As and window-wide Save and Close. */
export async function saveDocumentWithDialog(
  window: BrowserWindow,
  documents: DocumentHostService,
  documentId: string,
  saveAs = false,
  suggestedDirectory?: SaveDirectoryContext,
  passphrase?: string | null,
): Promise<DocumentSnapshot | null> {
  const session = documents.registry.get(documentId)
  const current = await session.drainIdentity()
  const project = !!session.glx
  if (!saveAs && current.binding.kind === 'file') return documents.saveToPath(documentId, undefined, false, undefined, undefined, passphrase)
  const currentName = current.binding.kind === 'file' ? current.binding.path : current.binding.suggestedName
  const isHtml = current.kind === 'text' && /\.html?$/i.test(currentName)
  const originalExtension = path.extname(currentName).slice(1)
  const extension = project ? 'glx' : (current.binding.kind === 'file' || isHtml) && originalExtension
    ? originalExtension : current.kind === 'markdown' ? 'md' : 'txt'
  let defaultPath: string
  if (current.binding.kind === 'file') defaultPath = project ? nativeProjectFilename(current.binding.path) : current.binding.path
  else {
    let directory: string
    if (suggestedDirectory) {
      const resolved = await operateWorkspaceFiles({ type: 'resolve', workspaceId: suggestedDirectory.workspaceId, entryId: suggestedDirectory.directoryEntryId })
      if (resolved.kind !== 'directory') throw new Error('当前保存位置不是文件夹，请重新选择目录')
      directory = resolved.resolvedPath
    } else {
      directory = path.join(app.getPath('userData'), 'workbench-v2', 'space')
      await fs.mkdir(directory, { recursive: true })
    }
    defaultPath = path.join(directory, path.basename(current.binding.suggestedName))
  }
  const result = await dialog.showSaveDialog(window, {
    title: saveAs ? '另存文档' : '保存文档',
    defaultPath,
    filters: [{ name: project ? '果铃工程' : current.kind === 'markdown' ? 'Markdown 文档' : isHtml ? 'HTML 文档' : '文本文档', extensions: [extension] }],
    properties: ['showOverwriteConfirmation'],
  })
  if (result.canceled || !result.filePath) return null
  const selected = project ? nativeProjectSaveSelection(result.filePath)
    : { path: result.filePath, overwriteConfirmed: true }
  return documents.saveToPath(documentId, selected.path, selected.overwriteConfirmed, undefined, undefined, passphrase)
}
