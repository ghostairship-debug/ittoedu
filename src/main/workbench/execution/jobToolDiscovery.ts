import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import { toolRegistration } from '../../../core/tools/ToolCatalog'
import type { ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { ToolResult } from '../../../shared/workbench/tools'

const continuationTools = ['job.status', 'job.wait', 'job.cancel'] as const
const jobStates = new Set(['preparing', 'running', 'ready', 'failed', 'cancelled', 'unknown', 'unapplied', 'unconfigured'])

function producerJob(result: ToolResult | null | undefined, runId: string, prefix: string): string | undefined {
  if (result?.kind !== 'read' || !result.data || typeof result.data !== 'object' || Array.isArray(result.data)) return
  const data = result.data as Record<string, unknown>
  if (typeof data.job !== 'string' || !data.job.startsWith(prefix) || data.job.length <= prefix.length
    || typeof data.status !== 'string' || !jobStates.has(data.status) || typeof data.stopped !== 'boolean'
    || data.runId !== undefined && data.runId !== runId
    || data.jobId !== undefined && data.jobId !== data.job) return
  return data.job
}

/** Discovery only: the existing invocation receipt and job owner retain all authority. */
export async function discloseProducedJobTools(gateway: Pick<DocumentToolGateway, 'lookup' | 'loadToolFamilies'>,
  runId: string, tool: ExecutionToolRecord): Promise<void> {
  if (tool.state !== 'returned' || tool.notInvokedReason) return
  const effect = toolRegistration(tool.call.name)?.effect
  const prefix = effect === 'compute-job' ? 'compute-' : effect === 'delegation-job' ? 'delegate-' : undefined
  if (!prefix) return
  const job = producerJob(tool.result, runId, prefix)
  if (!job) return
  try {
    // lookup binds the original run, call identity and request digest. Do not
    // infer ownership from a model argument or an arbitrary read object's job.
    const receipt = await gateway.lookup(runId, tool.callId, tool.call)
    if (producerJob(receipt, runId, prefix) !== job) return
    await gateway.loadToolFamilies(runId, [], continuationTools)
  } catch {
    // The producer is already acknowledged. A discovery failure cannot turn
    // it into a failed/unknown operation or replay it; tools.load still works.
  }
}
