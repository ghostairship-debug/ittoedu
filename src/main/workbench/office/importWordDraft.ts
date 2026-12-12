import path from 'node:path'
import type { FileArtifactBinding } from '../../../shared/workbench/mediaFiles'
import { OfficeFileService, type OfficeFileHost } from './OfficeFileService'
import { importFlowDocumentOffThread } from './officeContentWorker'

/** A Flow copy is a projection of a specific open document version. Never flush to disk or silently fall back to the original. */
export async function importWordDraft(host: OfficeFileHost, binding: FileArtifactBinding, authorize: (filename: string) => Promise<string>) {
  const service = new OfficeFileService(host)
  const filename = service.verifyDraftTarget(binding)
  const authorized = await authorize(filename)
  if (path.extname(authorized).toLowerCase() !== '.docx') throw new Error('仅支持把已打开的 DOCX 文稿转为 Flow。')
  const bytes = await service.readWorking(binding)
  const imported = await importFlowDocumentOffThread(authorized, bytes)
  service.verifyDraftTarget(binding)
  return imported
}
