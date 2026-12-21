import type { DocumentOperationResult } from '../../shared/workbench/document'
import type { ToolResult } from '../../shared/workbench/tools'

/** Historical settlement data only. An interrupted operation must not be replayed after a cutover. */
export interface ContentApplyDiagnostic {
  level: 'info' | 'warning' | 'error'
  code: string
  message: string
  reference?: string
  sourcePath?: readonly number[]
  instanceId?: string
  repairable?: boolean
  file?: string
  line?: number
  column?: number
  lineText?: string
}
export interface PublicContentApplyReceipt {
  commit: 'committed' | 'unchanged' | 'not_committed' | 'unknown'
  usability: 'usable' | 'partial' | 'unusable' | 'unverified'
  delivery: 'not_requested'
  diagnostics: ContentApplyDiagnostic[]
  insertedIds: string[]
  receipt?: DocumentOperationResult
}

export function publicOperationReceipt(receipt: DocumentOperationResult): DocumentOperationResult {
  if ('applied' in receipt) return {
    status: receipt.status, documentId: receipt.documentId, operationId: receipt.operationId,
    code: receipt.code, message: receipt.message, applied: false,
  }
  return { status: receipt.status, documentId: receipt.documentId, operationId: receipt.operationId,
    beforeRevision: receipt.beforeRevision, revision: receipt.revision, persistence: receipt.persistence,
    ...(receipt.projectSource && { projectSource: { path: receipt.projectSource.path, version: receipt.projectSource.version } }),
    ...(receipt.projectLayout && { projectLayout: receipt.projectLayout }) }
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** The Gateway public boundary also covers ordinary object writes and operation lookup.
 * It runs after internal ACK/recovery consumers, never on their stored receipts. */
export function publicWriteToolResult(name: string, result: ToolResult): ToolResult {
  if (result.kind === 'document-operation') return { ...result, result: publicOperationReceipt(result.result) }
  if (result.kind !== 'read' || !record(result.data)) return result
  if (['image.generate', 'image.edit', 'image.status'].includes(name)
    && record(result.data.application) && record(result.data.application.receipt))
    return { ...result, data: { ...result.data, application: { ...result.data.application,
      receipt: publicOperationReceipt(result.data.application.receipt as DocumentOperationResult) } } }
  return result
}
