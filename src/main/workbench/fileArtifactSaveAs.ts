import path from 'node:path'
import { dialog, type BrowserWindow } from 'electron'
import { AgentFileOutcomeUnknown } from '../../core/tools/AgentFileTools'
import { DesktopOperationError } from '../errors'
import type { FileArtifactSaveAsRequest, FileArtifactSaveAsResult } from '../../shared/workbench/fileArtifactSaveAs'
import { documentHost } from './documentHost'
import { selectedExportStamp } from './selectedExport'
import { assertAuthorizedWorkspacePath } from './workspaceFilesDesktopService'
import { validateWorkspaceEntryName } from './WorkspaceFiles'
import { OfficeFileService } from './office/OfficeFileService'
import { operateOfficeDocument } from './officeDocumentDesktopService'
import { readPptxPreview } from './officePreviewDesktopService'
import { prepareMediaFileContent } from './mediaFiles/MediaFilesService'

const pathKey = (filename: string) => process.platform === 'win32' ? path.resolve(filename).toLowerCase() : path.resolve(filename)
const invalidTarget = (message: string, suggestion = '请换一个文件名或位置。当前修改已保留。') =>
  new DesktopOperationError('FILE_ARTIFACT_SAVE_AS_FAILED', '另存为未完成', message, suggestion)

export async function saveFileArtifactAs(window: BrowserWindow, input: FileArtifactSaveAsRequest): Promise<FileArtifactSaveAsResult | null> {
  const host = documentHost(), artifacts = host.artifacts
  const office = new OfficeFileService(host)
  const source = input.kind === 'office'
    ? { ...input.binding, path: office.verifyDraftTarget(input.binding) }
    : artifacts.media.hasImage(input.binding) ? input.binding : artifacts.resolveBinding(input.binding)
  const image = input.kind === 'media' ? artifacts.media.preparedImage(source, input.operations) : undefined
  const held = input.kind === 'office' ? office.holdsDraftBytes(input.binding) : !!image
  await assertAuthorizedWorkspacePath(source.path, held ? 'held-draft' : undefined)
  const extension = path.extname(source.path).toLowerCase()
  if (!extension || input.kind === 'office' && !['.docx', '.xlsx', '.pptx'].includes(extension)) throw invalidTarget('此文件格式不支持另存。', '当前修改已保留。')
  const suggested = path.join(path.dirname(source.path), `${path.basename(source.path, path.extname(source.path))} - 副本${extension}`)
  const result = await dialog.showSaveDialog(window, {
    title: '另存为',
    defaultPath: suggested,
    filters: [{ name: `${extension.slice(1).toUpperCase()} 文件`, extensions: [extension.slice(1)] }],
    properties: ['showOverwriteConfirmation'],
  })
  if (result.canceled || !result.filePath) return null
  const selectedExtension = path.extname(result.filePath).toLowerCase()
  if (selectedExtension && selectedExtension !== extension) throw invalidTarget(`此文件应保存为 ${extension}。`, '请保留原文件扩展名，或只填写文件名。')
  const filename = path.basename(result.filePath) + (selectedExtension ? '' : extension)
  try { validateWorkspaceEntryName(filename) }
  catch { throw invalidTarget('文件名不可用。', '请缩短名称并去掉特殊字符后重试。') }
  // Capture the picker-confirmed file before workspace resolution or queued file access.
  const selected = selectedExtension ? await selectedExportStamp(result.filePath) : undefined
  const directory = await assertAuthorizedWorkspacePath(path.dirname(result.filePath)).catch(() => {
    throw invalidTarget('所选文件夹不可用。', '请在已授权的工作空间内选择其他文件夹。')
  })
  const target = path.join(directory, filename)
  const targetKey = pathKey(target)
  if (pathKey(source.path) === targetKey) throw invalidTarget('所选文件就是原件。')
  if (input.openPaths.some(open => pathKey(open) === targetKey)) throw invalidTarget('目标文件已在工作台打开。')
  const overwrite = selected === undefined ? undefined : await artifacts.bind(target, selected)
  if (input.kind === 'media') {
    // Only a matching prepared preview can survive an external replacement.
    // A different request still needs the original version on disk.
    const bytes = image ?? (await prepareMediaFileContent(await artifacts.read(source), input.operations)).bytes
    const saved = await artifacts.saveCopy(source, target, bytes, overwrite, input.operations)
    const snapshot = await artifacts.media.open(saved)
    artifacts.media.release(source)
    return { kind: 'media', snapshot }
  }
  const snapshot = await office.saveWorkingAs(input.binding, target, overwrite, async saved => {
    const opened = extension === '.pptx'
      ? await readPptxPreview({ type: 'pptx-preview.open', path: saved.path, draft: true })
      : await operateOfficeDocument({ type: 'office-document.open', path: saved.path, draft: true })
    if (!opened) throw new DesktopOperationError('FILE_ARTIFACT_REOPEN_FAILED', '副本已写入', '工作台未能打开新副本。', '当前仍在编辑原稿，请先检查副本。')
    if (office.baseBinding(opened.binding).fileVersion !== saved.fileVersion)
      throw new AgentFileOutcomeUnknown('副本已写入，但重新打开时文件已改变。当前修改已保留，请先检查副本。')
    return opened
  })
  return { kind: 'office', snapshot }
}
