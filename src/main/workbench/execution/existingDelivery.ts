import path from 'node:path'
import { compileExistingDelivery, type ExistingDelivery } from '../../../core/tools/WorkflowIntent'
import { existingDeliveryStart } from '../../../core/tools/WorkflowTools'
import { committedFact, contentApplyFact, isDynamicResourceNotice, serviceToolOutcome, toolFailed } from '../../../core/tools/modelToolResult'
import { programLayoutIssues, programVerificationSummary } from './programEditVerification'
import { isOrdinaryTool, ordinaryToolEffect } from '../../../core/tools/ordinaryTools'
import type { DocumentSnapshotHead } from '../../../shared/workbench/document'
import type { DocumentSaveExpectedDocument } from '../../../shared/workbench/documentSave'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import { availableProgramNames } from '../delivery/programNames'
import { currentContentRepaired, savedSelection, writtenCompanion, type SettledExecutionRun } from './executionOutcome'

export async function prepareExistingDelivery(record: ExecutionRunRecord, submission: ExecutionToolRecord, intent: ExistingDelivery,
  snapshot: Pick<DocumentSnapshotHead, 'documentId' | 'epoch' | 'revision' | 'kind' | 'binding'>) {
  const { documentId, epoch, revision, binding } = snapshot
  if (snapshot.kind !== 'course-v10' || !record.input.workspaceRoot) throw new Error('请在当前工作空间中选择要交付的 GLX 工程。')
  const index = record.tools.indexOf(submission)
  const prior = record.tools.slice(0, index)
  // A model may issue the edit and the handoff in one turn. Never publish the
  // previous contents if that edit was rejected or a person changed it since.
  for (const [position, tool] of record.tools.entries()) {
    const { call } = tool
    if (tool.requestId !== submission.requestId || position === index
      || position < index && !toolFailed(call.name, tool.result)) continue
    // Only a professional workflow can have e.g. pending object edits or a legacy batch.
    const hasEffect = isOrdinaryTool(call.name) ? ordinaryToolEffect(call.name, call.input) !== null
      : (await import('../../../core/tools/ToolCatalog.js')).toolEffectNames(call).length > 0
    if (!hasEffect) continue
    if (position < index) throw new Error('本次修改未全部成功，尚未交付。请先核对失败的操作。')
    throw new Error('本轮还有修改等待处理，尚未交付。请先确认后续修改结果，再单独提交交付请求。')
  }
  const lastEdit = prior.findLast(tool => committedFact(tool.call.name, tool.result)?.documentId === documentId)
  const commit = lastEdit && committedFact(lastEdit.call.name, lastEdit.result)
  // Measurements describe deltas. A later edit can have no *new* overlap
  // while the earlier one still needs the author's judgement.
  if (prior.some(tool => tool.requestId === submission.requestId
    && committedFact(tool.call.name, tool.result)?.documentId === documentId && programLayoutIssues(tool).length))
    throw new Error('画面实测有布局问题，尚未交付。请根据修改回执修正或核实设计后继续。')
  const selected = record.input.documents.find(doc => doc.documentId === documentId)
  const expected = commit?.revision ?? selected?.revision
  if (expected !== undefined && expected !== revision || selected?.epoch && selected.epoch !== epoch)
    throw new Error('确认后工程又有改动，尚未另存或导出。请确认要交付的当前版本。')
  const source = binding.kind === 'file' ? binding.path : undefined
  const stem = path.parse(binding.kind === 'file' ? binding.path : binding.suggestedName).name.replace(/[<>:"/\\|?*]/g, '_') || '互动作品'
  const saveAs = intent.saveAs === true ? stem + '-改版.glx' : intent.saveAs
  const offline = intent.offline === true ? (saveAs?.slice(0, -4) ?? stem) + '.html' : intent.offline
  const names = await availableProgramNames(record.input.workspaceRoot, saveAs, offline, source)
  return { definition: compileExistingDelivery(intent.target, names.saveAs, names.offline),
    deliveryVersion: { documentId, epoch, revision } }
}

/** Selected at workflow acceptance, never supplied in file tool arguments.
 * A retry only changes the failed export's operation id, not this revision. */
export function existingDeliveryVersion(record: ExecutionRunRecord, nodeId: string, sources: ReadonlyMap<string, ExecutionRunRecord>) {
  if (nodeId !== 'existing:save' && nodeId !== 'existing:export') return
  const owner = sources.get(record.workflow?.runtime?.ownerRunId ?? record.runId)
  const submission = owner?.tools.find(tool => tool.call.name === 'workflow' && tool.result?.kind === 'read'
    && existingDeliveryStart.safeParse(tool.call.input).success)
  const version = submission?.result?.kind === 'read'
    ? (submission.result.data as { deliveryVersion?: DocumentSaveExpectedDocument }).deliveryVersion : undefined
  if (!version) throw new Error('未找到原交付版本，未重放保存或导出。')
  return version
}

export function retryableOfflineExport(receipt?: ExecutionToolRecord) {
  if (receipt?.origin !== 'host' || receipt.state !== 'returned' || !receipt.hostExpectedDocument
    || receipt.call.name !== 'document.export' || receipt.result?.kind !== 'error' || receipt.result.code !== 'delivery-rejected') return false
  const data = receipt.result.data as { status?: string; format?: string; files?: unknown[] } | undefined
  return data?.status === 'rejected' && data.format === 'html-offline' && !data.files?.length
}

/** Static analysis cannot enumerate every dynamic resource. Keep those
 * notices visible without treating them as evidence of broken content. */
export function programEditNeedsReview(tool: ExecutionToolRecord) {
  const { call: { name }, result } = tool
  const apply = contentApplyFact(name, result)
  return serviceToolOutcome(name, result)?.status === 'applied-with-diagnostics'
    || !!apply?.diagnostics.some(item => item.level === 'error' || item.level === 'warning' && !isDynamicResourceNotice(item))
}

// A completed project export does not settle a separate workbook draft.
// Leave the decision to save, copy, or explain the draft to the assistant.
export function hasPendingOfficeDraft(tools: readonly ExecutionToolRecord[]) {
  const drafts = new Map<string, string>()
  for (const { call, result } of tools) {
    if (!call.name.startsWith('office.') || result?.kind !== 'read') continue
    const data = result.data as { path?: string; binding?: { fileVersion?: string }; sourcePath?: string; sourceVersion?: string }
    const status = serviceToolOutcome(call.name, result)?.status
    if (status === 'draft-applied' && data.path && data.binding?.fileVersion) drafts.set(data.path, data.binding.fileVersion)
    if (status === 'saved') {
      if (data.sourcePath && data.sourceVersion === drafts.get(data.sourcePath)) drafts.delete(data.sourcePath)
      else if (!data.sourcePath && data.path) drafts.delete(data.path)
    }
  }
  return drafts.size > 0
}

export function existingDeliverySummary(record: SettledExecutionRun, last: ExecutionToolRecord) {
  const state = record.workflow!
  const submission = record.tools.find(tool => tool.call.name === 'workflow' && tool.result?.kind === 'read'
    && existingDeliveryStart.safeParse(tool.call.input).success)
  if (!submission || submission.callId !== last.callId && (last.call.input as { action?: string })?.action !== 'retry') return
  const { delivery } = existingDeliveryStart.parse(submission.call.input)
  if (delivery.continueAfterSave || Object.values(state.nodes).some(node => node.status !== 'succeeded')) return
  const child = (id: string) => record.tools.find(tool => tool.origin === 'host' && tool.callId === state.nodes[id]?.callId)
  const save = child('existing:save'), reader = child('existing:export')
  const saved = save && savedSelection(save)
  const exported = reader && writtenCompanion(record, reader)
  if (delivery.saveAs && !saved || delivery.offline && !exported) return
  const version = save?.hostExpectedDocument ?? reader?.hostExpectedDocument
  if (!version) return
  // The ordinary assistant still needs to resolve real content defects.
  const edits = record.tools.filter(tool => committedFact(tool.call.name, tool.result)?.documentId === version.documentId
    && !currentContentRepaired(tool))
  if (edits.some(programEditNeedsReview)) return
  const dynamic = edits.some(tool => contentApplyFact(tool.call.name, tool.result)?.diagnostics.some(item => item.level === 'warning'))
  const changed = (record.currentDocuments?.[version.documentId]?.revision ?? 0) > version.revision
  const relative = (name: string) => path.relative(record.input.workspaceRoot!, name)
  const current = edits.findLast(tool => committedFact(tool.call.name, tool.result)?.revision === version.revision)
  return (saved?.path ? '已另存 ' + relative(saved.path) + '，原工程保留。' : '')
    + (exported?.path ? '已导出 ' + relative(exported.path) + '。' : '')
    + programVerificationSummary(current)
    + (changed ? '交付开始后的新修改留在当前稿中。' : '')
    + [...new Set([...(saved?.warnings ?? []), ...(exported?.warnings ?? [])])].join('。')
    + (dynamic ? '动态资源及播放效果尚未核验。' : '播放效果尚未核验。')
}
