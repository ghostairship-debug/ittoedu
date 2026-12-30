import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { plannedWorkflowProduct } from '../../../core/tools/WorkflowIntent'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import type { WorkflowMaterialInput } from '../../../shared/workbench/workflowDiscovery'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { resourcePath } from '../documentSourceResources'
import { registerSavedPage, type EffectivePageDraftStore } from './effectivePageDraft'
import { createAndReviewPage } from './htmlCreation'
import { pageVerdict, settleInspection } from './pageDelivery'
import { inspectSavedHtml } from './standaloneHtmlDelivery'
import { workflowOutputValue } from './workflowExecution'
import { siteSave } from './dataSiteWorkflow'

type Context = {
  record: ExecutionRunRecord; signal: AbortSignal; store: EffectivePageDraftStore
  sources: ReadonlyMap<string, ExecutionRunRecord>
  bindings: ReadonlyMap<string, WorkflowMaterialInput[]>
  started: (file: string) => Promise<unknown>
  preview: (save: ExecutionToolRecord, id: string, call: ModelToolCall) => Promise<ExecutionToolRecord>
  context: (save: ExecutionToolRecord) => Pick<Parameters<typeof createAndReviewPage>[2], 'current' | 'now' | 'events'>
}

/** Inspect only the actual publication. The graph's save is the sole writer.
 * One preview session at a time keeps each action on the corresponding page. */
export async function reviewStudioPages({ record, signal, store, sources, bindings, started, preview, context }: Context) {
  const state = record.workflow!
  const root = record.input.workspaceRoot
  const details: string[] = [], remaining: string[] = []
  let reviewedDetail = false
  for (const node of state.definition.nodes) {
    // The site has one index and a single layout shared by all detail pages.
    // The delivery report separately checks every page's write receipt.
    const site = siteSave(node)
    if (site && site.destination !== 'index.html') {
      if (reviewedDetail) continue
      reviewedDetail = true
    }
    const product = site ? { file: site.destination, portableHtml: true } : plannedWorkflowProduct(state.definition, node)
    const id = site ? node.id : node.needs?.[0]
    if (!product?.portableHtml || !id) continue
    const slots = bindings.get(id)
    if (!slots || (!site && !state.definition.nodes.some(n => n.id === id && n.kind === 'worker' && n.singlePass))) continue
    const save = record.tools.find(t => t.callId === state.nodes[node.id]?.callId)
    const sealed = save?.result
    if (!save || sealed?.kind !== 'read') {
      const detail = product.file + ' 的保存回执不可用，尚未检查。'
      details.push(detail)
      remaining.push(detail)
      continue
    }
    // The original receipt is shared with a completed checkpoint. Register,
    // inspect and settle the page on the same new receipt in the live run.
    const data = { ...sealed.data as { path: string; version: string; status: string } }
    const receipt = { ...sealed, data }
    save.result = receipt
    const result = workflowOutputValue(state, id, sources) as { data?: { pageSteps?: unknown[]; snapshot?: { pageSteps?: unknown[] } } }
    const steps = (result?.data?.snapshot ?? result?.data)?.pageSteps
    let verdict: ReturnType<typeof pageVerdict> = { status: 'partial', interaction: steps ? 'not_dispatched' : 'not_requested',
      detail: '未能核实已保存版本，未执行交互。' }
    signal.throwIfAborted()
    await started(product.file)
    try {
      if (!root || data.status !== 'written') throw new Error()
      const file = await resourcePath(root, product.file, { rejectSymlinks: true })
      if (!sameWorkspacePath(file, data.path)) throw new Error()
      const bytes = await readFile(file, { signal })
      if ('sha256:' + createHash('sha256').update(bytes).digest('hex') !== data.version) throw new Error()
      // The document owner keeps the portable UTF-8 signature in the editable source.
      const source = bytes.toString('utf8')
      const draft = await registerSavedPage(root, { store, path: file, callId: save.callId, source, receipt, inlined: true })
      await inspectSavedHtml(record, draft, signal, true, slots.some(slot => !!slot.source))
      const { inspection } = await createAndReviewPage((key, call) => preview(save, key, call), signal,
        { ...context(save), store, saved: { path: file, callId: save.callId, steps }, source, receipt })
      if (inspection) {
        verdict = pageVerdict(inspection)
        // This graph explicitly delivers a self-contained copy. An editor
        // preview alone cannot confirm the required image in that copy.
        if (verdict.status === 'passed' && inspection.delivery?.status === 'unverified')
          verdict = { ...verdict, status: 'partial' }
        settleInspection(inspection, draft, verdict.status)
      }
    } catch {
      signal.throwIfAborted()
      if (record.tools.some(tool => tool.callId === save.callId + ':check'))
        verdict = { status: 'partial', interaction: 'dispatched_unverified', detail: '操作结果未核实，未重复执行。' }
    }
    Object.assign(data, { pageReview: verdict })
    const detail = product.file + '　' + verdict.detail
    details.push(detail)
    if (verdict.status !== 'passed') remaining.push(detail)
  }
  return { details, remaining }
}
