import { currentExport, exportFact, saveFact, savedFilePath } from './modelToolResult'
import { sameWorkspacePath } from '../../shared/workspaceIdentity'
import { isHtmlActionTool, type ViewCheckReceipt } from './ViewActionTools'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../shared/workbench/execution'
import type { ActionReceiptFacts, PreviewDelta } from '../../shared/workbench/toolPorts'
import type { ToolResult } from '../../shared/workbench/tools'
import { isViewObservationTool } from '../../shared/workbench/viewObservation'
import { proposedStoryboard } from '../../shared/workbench/storyboardChat'
import type { ExecutionRunDisplay } from '../../shared/workbench/executionDesktop'

type PreviewIdentity = Pick<PreviewDelta, 'documentId' | 'epoch' | 'revision' | 'bindingVersion'>
function samePreview(id: PreviewIdentity | undefined, last: PreviewDelta) {
  return id?.documentId === last.documentId && id.epoch === last.epoch
    && id.revision === last.revision && id.bindingVersion === last.bindingVersion
}

function observation(result?: ToolResult) {
  if (result?.kind === 'read' || result?.kind === 'error')
    return result.data as { actionReceipt?: ActionReceiptFacts; check?: ViewCheckReceipt; identity?: PreviewIdentity } | undefined
}

function previewName(run: ExecutionRunRecord, path: string) {
  const file = path.replace(/\\/g, '/'), root = run.input.workspaceRoot?.replace(/\\/g, '/').replace(/\/+$/, '')
  return root && file.startsWith(root + '/') ? file.slice(root.length + 1) : file.split('/').pop()
}

// A new page can be written before it has a document session. Its writer
// records the verified preview identity once the saved source is opened.
function writtenPreview(run: ExecutionRunRecord, preview: PreviewDelta) {
  for (const tool of run.tools) {
    if (tool.state !== 'returned' || tool.call.name !== 'file.write' || tool.result?.kind !== 'read') continue
    const path = savedFilePath(tool)
    if (!path) continue
    const { effectiveDraft } = tool.result.data as {
      effectiveDraft?: { callId: string; path: string; status: string; identity?: ExecutionToolRecord['hostExpectedDocument'] }
    }
    const id = effectiveDraft?.identity
    if (!id || effectiveDraft?.status !== 'verified' || effectiveDraft.callId !== tool.callId || effectiveDraft.path !== path
      || id.documentId !== preview.documentId || id.epoch !== preview.epoch || id.revision !== preview.revision) continue
    return previewName(run, path)
  }
}

// An exported page opens in its own document session. Link the host's
// actual review target to the same delivery, never to the source save.
function exportedPreview(run: ExecutionRunRecord, last: PreviewDelta) {
  const index = run.tools.findLastIndex(tool => tool.state === 'returned'
    && (tool.call.name === 'view.observe' || tool.call.name === 'view.check')
    && samePreview(observation(tool.result)?.identity, last))
  const view = run.tools[index]
  const path = (view?.call.input as { path?: unknown } | undefined)?.path
  if (view?.origin !== 'host' || view.result?.kind !== 'read' || typeof path !== 'string') return
  for (let i = index - 1; i >= 0; --i) {
    const tool = run.tools[i]!
    if (tool.origin !== 'host' || tool.requestId !== view.requestId) return
    if (tool.call.name !== 'document.export') continue
    const expected = tool.hostExpectedDocument
    const fact = tool.state === 'returned' && exportFact(tool.call.name, tool.result)
    if (!expected || !fact || !currentExport(fact) || fact.format !== 'html-offline' || !fact.path
      || fact.documentId !== expected.documentId || fact.epoch !== expected.epoch
      || fact.exportedRevision !== expected.revision || fact.documentId === last.documentId) return
    const root = run.input.workspaceRoot?.replace(/[\\/]+$/, '')
    if (!sameWorkspacePath(path, fact.path) && !(root && sameWorkspacePath(root + '/' + path, fact.path))) return
    const name = previewName(run, fact.path)
    if (name) return { name, sourceRevision: fact.exportedRevision }
    return
  }
}

// The next action can return without any late DOM event. Its receipt then
// supersedes the previous action's deltas, but only within this live preview.
function latestAction(run: ExecutionRunRecord, last: PreviewDelta) {
  for (let i = run.tools.length - 1; i >= 0; --i) {
    const tool = run.tools[i]!
    if (tool.state !== 'returned' || !(isViewObservationTool(tool.call.name) || isHtmlActionTool(tool.call.name))) continue
    const data = observation(tool.result)
    const current = data?.identity
    const steps = data?.check?.steps
    if (last.kind !== 'closed' && tool.receiptTime !== undefined && tool.receiptTime >= last.at
      && samePreview(current, last)) {
      const step = steps?.at(-1)
      const receipt = observation(step?.result)?.actionReceipt ?? data?.actionReceipt
      if (receipt?.operationId || step) return { receipt, target: step?.target?.label, at: tool.receiptTime }
    }
    if (!last.operationId) continue
    const match = steps?.find(step => observation(step.result)?.actionReceipt?.operationId === last.operationId)
    if (match) return { receipt: observation(match.result)?.actionReceipt, target: match.target?.label }
    if (data?.actionReceipt?.operationId === last.operationId) return { receipt: data.actionReceipt }
  }
}

export function previewFacts(run: ExecutionRunRecord, last: PreviewDelta): NonNullable<ExecutionRunDisplay['preview']> {
  const binding = run.documentBindings?.[last.documentId]
  const saved = binding?.epoch === last.epoch && binding.savedRevision === last.revision || run.tools.some(tool => {
    const fact = tool.state === 'returned' && saveFact(tool.call.name, tool.result)
    return fact && fact.documentId === last.documentId && fact.epoch === last.epoch && fact.savedRevision === last.revision
  })
  const exported = exportedPreview(run, last)
  const written = writtenPreview(run, last)
  const action = latestAction(run, last)
  if (!action?.receipt) return { saved, written, exported, action }
  const { operationId, dispatch, application, goal } = action.receipt
  return { saved, written, exported, action: { ...action, receipt: { operationId, dispatch, application, goal } } }
}

/** Project from the live record before the first clone. Never enumerate message
 * bodies, tool arguments, or the retained pixels of intermediate steps. */
export function executionDisplay(record: ExecutionRunRecord): ExecutionRunDisplay {
  const { runId, version, status, createdAt, workflow, delegatedBy, failure, documentPaths, previewDeltas } = record
  const { conversationId, directOutput, selection, permission } = record.input
  const last = previewDeltas?.at(-1)
  return {
    runId, version, status, createdAt, workflow, delegatedBy, failure, documentPaths, previewDeltas,
    input: { conversationId, directOutput, selection, permission },
    preview: last && previewFacts(record, last),
    storyboardProposal: proposedStoryboard(record),
    requests: record.requests.map(({ kind, selection, failure, usage, inputTokens, outputTokens }) =>
      ({ kind, selection, failure, usage, inputTokens, outputTokens })),
    tools: record.tools.map(({ origin, notInvokedReason, state, call }) =>
      ({ origin, notInvokedReason, state, call: { name: call.name } })),
  }
}
