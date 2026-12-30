import { currentExport, exportFact } from '../../../core/tools/modelToolResult'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import { boundExportReceipt, deliveryObservation, deliveryPath, revisionDeliveryIssues } from './executionOutcome'

/** Bind automatic previews and follow-up checks to the reader actually written.
 * Ordinary observations of an editable page still follow its current draft. */
export function exportedPageForCheck(record: ExecutionRunRecord, tool: ExecutionToolRecord) {
  const host = tool.origin === 'host'
  if (tool.call.name !== 'view.check' && tool.call.name !== 'view.observe') return
  const input = tool.call.input as { path?: string; project?: string } | null
  if (typeof input?.path !== 'string' || input.project) return
  const target = deliveryPath(record, input.path)
  const paired = host && tool.callId.replace(/:(?:preview|revisit)(?::mobile)?$/, ':export')
  for (let i = record.tools.length - 1; i >= 0; i--) {
    const candidate = record.tools[i]!
    if (host && (candidate.origin !== 'host' || candidate.callId !== paired)) continue
    const output = exportFact(candidate.call.name, candidate.result)
    if (output?.format !== 'html-offline' || output.status !== 'written' || !output.path
      || deliveryPath(record, output.path) !== target) continue
    if (!output.fileVersion) return
    // Author write + run is one request. Its run is dispatched after the
    // confirmed export, even though it was journaled before the host export.
    const sameBatch = candidate.requestId === tool.requestId && currentExport(output) && boundExportReceipt(record, candidate)
      && !record.tools.slice(i + 1).some(t => t.revisionDelivery && deliveryPath(record, t.revisionDelivery.path) === target)
    if (host || sameBatch) return { path: output.path, fileVersion: output.fileVersion }
    // A later direct edit of the reader owns its own review. Only an
    // outstanding check for this destination can claim a manual retry.
    if (!revisionDeliveryIssues(record).some(issue => {
      const intent = record.tools.find(t => t.callId === issue.callId)?.revisionDelivery
      if (intent?.check === undefined || intent.documentId !== output.documentId) return false
      const checks = Array.isArray(intent.check) ? intent.check : [intent.check]
      if (!checks.some(request => deliveryObservation(request) === (tool.call.name === 'view.observe'))) return false
      const destination = intent.reuseDestination
        ? (record.tools.find(t => t.origin === 'host' && t.callId === issue.callId + ':export')?.call.input as { destination?: string })?.destination
        : intent.destination
      return !!destination && deliveryPath(record, destination) === target
    })) return
    return { path: output.path, fileVersion: output.fileVersion }
  }
}
