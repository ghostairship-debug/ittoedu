import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { dialog, type BrowserWindow } from 'electron'
import type { LessonDesktopRequest, LessonDesktopResult } from '../../../shared/lessonDesktopContract'
import type { OfficeContentRequest, OfficeFormat } from '../../../shared/workbench/officeFiles'
import { UserFacingError } from '../../../shared/errors'
import { documentHost } from '../documentHost'
import { WorkspaceFilesError, validateWorkspaceEntryName } from '../WorkspaceFiles'
import { assertAuthorizedWorkspacePath } from '../workspaceFilesDesktopService'
import { OfficeFileService } from './OfficeFileService'

const defaults: Record<OfficeFormat, string> = { docx: 'Word 文档', xlsx: 'Excel 工作簿', pptx: 'PowerPoint 演示文稿' }
const pathKey = (filename: string) => process.platform === 'win32' ? path.resolve(filename).toLowerCase() : path.resolve(filename)

function blank(format: OfficeFormat): Extract<OfficeContentRequest, { operation: 'create' }> {
  switch (format) {
    case 'docx': return { format, operation: 'create', blocks: [{ type: 'paragraph', text: '' }] }
    case 'xlsx': return { format, operation: 'create', sheets: [{ name: 'Sheet1', rows: [] }] }
    case 'pptx': return { format, operation: 'create', slides: [{ title: '' }] }
  }
}

/** Save-dialog choices never grant access to a new tree or permission to replace a file. */
export async function createBlankOfficeFile(window: BrowserWindow, input: Extract<LessonDesktopRequest, { operation: 'create-office' }>): Promise<LessonDesktopResult> {
  const root = await assertAuthorizedWorkspacePath(input.directory)
  const extension = '.' + input.format
  const proposed = input.name?.trim() || '新建' + defaults[input.format]
  const suggested = proposed.toLowerCase().endsWith(extension) ? proposed : proposed + extension
  validateWorkspaceEntryName(suggested)
  const result = await dialog.showSaveDialog(window, {
    title: '新建' + defaults[input.format] + ' · 请保存到当前工作空间',
    defaultPath: path.join(root, suggested),
    filters: [{ name: defaults[input.format], extensions: [input.format] }],
    properties: ['showOverwriteConfirmation'],
  })
  if (result.canceled || !result.filePath) return { cancelled: true }
  const ext = path.extname(result.filePath)
  if (ext && ext.toLowerCase() !== extension) throw new UserFacingError('文件扩展名不匹配', '当前新建的是' + defaults[input.format] + '。', '请使用 ' + extension + ' 扩展名。')
  const name = path.basename(result.filePath) + (ext ? '' : extension)
  validateWorkspaceEntryName(name)
  const directory = await assertAuthorizedWorkspacePath(path.dirname(result.filePath)).catch(() => null)
  const relative = directory && path.relative(root, directory)
  if (!directory || relative === '..' || relative?.startsWith('..' + path.sep) || (relative && path.isAbsolute(relative))) {
    throw new UserFacingError('保存目录不在当前工作空间', '为保护本地文件，未在所选位置写入。', '请在当前工作空间内保存，或先打开目标文件夹。')
  }
  const target = path.join(directory, name)
  const conflict = () => new UserFacingError('文件名已被占用', name + ' 已存在或正在编辑，原文件未覆盖。', '请使用其他文件名。')
  if (input.openPaths.some(filename => pathKey(filename) === pathKey(target))) throw conflict()
  const host = documentHost(), folder = await host.files.registerRoot(directory)
  try {
    const file = await new OfficeFileService(host).create({
      workspaceId: folder.workspaceId, targetDirectoryId: folder.rootEntryId, name, operationId: randomUUID(), exclusive: true,
    }, blank(input.format), { actor: 'human' })
    return { createdFile: { kind: 'file', path: file.binding.path, name } }
  } catch (error) {
    if (error instanceof WorkspaceFilesError && ['same-name-conflict', 'EEXIST'].includes(error.code)) throw conflict()
    throw error
  }
}
