import path from 'node:path'
import { documentHost } from './documentHost'
import { assertAuthorizedWorkspacePath } from './workspaceFilesDesktopService'
import { officeDocumentRequestSchema, type OfficeDocumentRequest, type OfficeDocumentSnapshot } from '../../shared/workbench/officeDocument'
import { OfficeFileService } from './office/OfficeFileService'
import { OfficeDraftUpdatedError } from './office/OfficeDrafts'
import type { OfficeFormat } from '../../shared/workbench/officeFiles'
import type { FileArtifactBinding } from '../../shared/workbench/mediaFiles'

/** Thin IPC adapter; existing OfficeFileService owns transformations and all writes/history. */
export async function operateOfficeDocument(request: OfficeDocumentRequest, hasTaskReferences: (filename: string) => boolean = () => false): Promise<OfficeDocumentSnapshot | undefined> {
  const input = officeDocumentRequestSchema.parse(request), host = documentHost()
  const service = new OfficeFileService(host)
  if (input.type === 'office-document.close') {
    if (hasTaskReferences(input.path)) {
      if (input.discard) throw new Error('仍有任务使用此 Office 草稿。可先保全编辑并关闭标签。')
      return
    }
    // Closing only releases the main-owned session. The original may have
    // been moved to trash after the editor opened it.
    await service.closeWorking(input.path, input.discard)
    return
  }
  const filename = input.type === 'office-document.open' ? input.path : host.artifacts.resolveBinding(service.baseBinding(input.binding)).path
  const authorized = await assertAuthorizedWorkspacePath(filename)
  const format = path.extname(authorized).slice(1).toLowerCase() as OfficeFormat
  if (format !== 'docx' && format !== 'xlsx') throw new Error('此编辑入口支持 DOCX、XLSX 原件')
  let diagnostics: OfficeDocumentSnapshot['diagnostics'], committed: FileArtifactBinding | undefined
  let inspection: OfficeDocumentSnapshot['inspection'] | undefined
  if (input.type === 'office-document.edit') {
    if (input.content.format !== format) throw new Error('修改内容格式与当前文件不一致')
    const result = await service.edit(input.binding, { ...input.content, operation: 'edit' }, {
      actor: 'human', expectedVersion: input.binding.fileVersion, historyLabel: format === 'docx' ? '编辑 Word 文稿' : '编辑 Excel 工作簿',
    })
    diagnostics = result.diagnostics; committed = result.binding; inspection = result.inspection
  } else if (input.type === 'office-document.undo' || input.type === 'office-document.redo') {
    const result = await service.moveHistory(input.binding, input.type === 'office-document.undo' ? 'undo' : 'redo', { expectedVersion: input.binding.fileVersion })
    committed = result.binding; inspection = result.inspection
  } else if (input.type === 'office-document.save') {
    committed = await service.saveWorking(input.binding)
  }
  let binding = committed ?? await service.bindWorking(authorized, input.type === 'office-document.open' && input.draft)
  for (let attempt = 0; ; attempt++) {
    try {
      const bytes = await service.readWorking(binding)
      const currentInspection = inspection ?? (await service.inspect(binding, format)).inspection
      const history = await service.history(binding)
      await service.readWorking(binding)
      return { binding, bytes, inspection: currentInspection, history, draftDirty: service.isDraftDirty(binding.path), ...(diagnostics ? { diagnostics } : {}) }
    } catch (error) {
      // A read can overlap an edit while its worker inspects the captured bytes.
      // Refresh only read-only opens in that same draft session. Mutation receipts
      // must remain pinned to what they committed; never replay a write or reopen a
      // closed/replaced session to make its receipt appear successful.
      if (input.type !== 'office-document.open' || !(error instanceof OfficeDraftUpdatedError) || attempt >= 2) throw error
      const latest = await service.bindWorking(authorized)
      service.verifyDraftSession(binding)
      binding = latest
    }
  }
}
