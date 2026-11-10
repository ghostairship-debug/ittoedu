import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { WorkflowNode, WorkflowNodeState, WorkflowState } from '../../../shared/workbench/workflow'
import { serviceToolOutcome, toolFailed } from './executionOutcome'
import { toolRegistration } from '../../../core/tools/ToolCatalog'
import { contextMessageId, projectModelDeliveryValue } from './ExecutionContextProjection'
import { resolveWorkflowInput } from './workflowGraph'

export function workflowOutputSource(node: WorkflowNodeState): string | undefined {
  if (!node.runId) return undefined
  if (node.resultCallId ?? node.callId) return `run:${node.resultRunId ?? node.runId}:tool:${encodeURIComponent((node.resultCallId ?? node.callId)!)}`
  if (node.messageIndex !== undefined) return contextMessageId(node.runId, node.messageIndex)
  return undefined
}

/** Read the original owner record. A graph stores references, never copied tool bodies. */
export function workflowOutputValue(state: WorkflowState, id: string, sources: ReadonlyMap<string, ExecutionRunRecord>): unknown {
  const node = state.nodes[id]
  if (!node || node.status !== 'succeeded') return undefined
  if (Object.hasOwn(node, 'output')) return node.output
  const sourceId = node.resultRunId ?? node.runId
  const source = sourceId ? sources.get(sourceId) : undefined
  if (node.resultCallId ?? node.callId) {
    const tool = source?.tools.find(value => value.callId === (node.resultCallId ?? node.callId))
    return tool?.state === 'returned' ? tool.result : undefined
  }
  return node.messageIndex !== undefined ? source?.messages[node.messageIndex]?.content : undefined
}

/** Invocation success and job completion are different facts. A wait remains running. */
export function settleWorkflowTool(node: WorkflowNodeState, tool: ExecutionToolRecord, now: number): void {
  if (tool.state !== 'returned') return
  if (tool.notInvokedReason) {
    const attempt = (node.attempt ?? 0) + 1
    for (const key of Object.keys(node)) Reflect.deleteProperty(node, key)
    Object.assign(node, { status: 'pending', attempt, reason: '原调用已证明未发起；等待当前任务重新编排，后续尝试使用新身份。' })
    return
  }
  const outcome = serviceToolOutcome(tool.call.name, tool.result)
  if (tool.call.name === 'job.wait' && outcome?.status === 'pending') return
  const data = tool.result?.kind === 'read' && tool.result.data && typeof tool.result.data === 'object'
    ? tool.result.data as { job?: unknown } : undefined
  const acceptedJob = outcome?.status === 'pending' && typeof data?.job === 'string' && !!data.job
    && (toolRegistration(tool.call.name)?.effect === 'delegation-job'
      || ['compute.run', 'image.generate', 'image.edit'].includes(tool.call.name))
  const failed = !tool.result || tool.observationFailure
    || toolFailed(tool.call.name, tool.result) && !acceptedJob
  node.status = failed ? 'failed' : 'succeeded'
  node.finishedAt = now
  if (failed) node.error = tool.result?.kind === 'error' ? tool.result.message
    : tool.observationFailure?.message ?? outcome?.message ?? '节点未取得成功回执；已发生的操作保留，未自动重放。'
}

export function workflowUnfinished(state: WorkflowState): string[] {
  return state.definition.nodes.filter(node => !['succeeded', 'skipped'].includes(state.nodes[node.id].status)).map(node => node.id)
}

/** A new instruction must reach the planner before an old graph can dispatch effects. */
export function workflowNeedsReview(record: ExecutionRunRecord): boolean {
  const state = record.workflow
  if (!state) return false
  const count = record.steering?.filter(value => !value.senderRunId).length ?? 0
  return !state.reviewedInput || state.reviewedInput.runId !== record.runId || state.reviewedInput.steeringCount !== count
}

/** Freeze one admitted node, not whichever branch happens to be active later. */
export function isolatedWorkflowHandoff(record: ExecutionRunRecord, definition: Extract<WorkflowNode, { kind: 'worker' }>,
  sources: ReadonlyMap<string, ExecutionRunRecord>) {
  const state = record.workflow!
  const dependencies = Object.fromEntries((definition.needs ?? []).map(id => [id, {
    status: state.nodes[id].status, sourceId: workflowOutputSource(state.nodes[id]),
    output: workflowOutputValue(state, id, sources),
  }]))
  return { name: state.definition.name, revision: state.revision,
    current: { id: definition.id, kind: 'worker' as const, task: definition.task,
      inputs: { dependencies, ...(definition.inputs === undefined ? {} : {
        provided: resolveWorkflowInput(definition.inputs, id => workflowOutputValue(state, id, sources)),
      }) } },
    context: { mode: 'isolated' as const, ...(definition.shared ? { shared: definition.shared } : {}),
      capabilityProfile: definition.capabilityProfile ?? 'general', skills: definition.skills ?? [] } }
}

/** A compact, source-backed stage handoff; it cannot grant permission or prove quality. */
export function workflowContextData(record: ExecutionRunRecord, sources: ReadonlyMap<string, ExecutionRunRecord>, projectOutput = true) {
  const state = record.workflow
  if (!state) return undefined
  const current = state.definition.nodes.find(node => node.id === state.activeNodeId)
  const inputs = Object.fromEntries((current?.needs ?? []).map(id => {
    const node = state.nodes[id], sourceId = workflowOutputSource(node)
    const output = workflowOutputValue(state, id, sources)
    return [id, { status: node.status, ...(sourceId ? { sourceId } : {}),
      ...(output === undefined ? {} : { output: projectOutput && sourceId ? projectModelDeliveryValue(output, sourceId,
        Math.max(1024, Math.floor(12000 / Math.max(1, current?.needs?.length ?? 1)))) : output }) }]
  }))
  return { name: state.definition.name, revision: state.revision, status: state.status, needsReview: workflowNeedsReview(record),
    schemaVersion: state.definition.schemaVersion,
    current: current?.kind === 'agent' ? { id: current.id, task: current.task, inputs } : null,
    nodes: state.definition.nodes.map(node => ({ id: node.id, kind: node.kind, status: state.nodes[node.id].status,
      ...(state.nodes[node.id].error ? { error: state.nodes[node.id].error } : {}),
      ...(state.nodes[node.id].reason ? { reason: state.nodes[node.id].reason } : {}),
      ...(state.nodes[node.id].jobId ? { job: state.nodes[node.id].jobId } : {}) })),
    ...(state.definition.schemaVersion === 2 ? { results: Object.fromEntries(state.definition.nodes
      .filter(node => state.nodes[node.id].status === 'succeeded' && (node.kind === 'worker'
        || !state.definition.nodes.some(other => other.needs?.includes(node.id))))
      .map(node => { const sourceId = workflowOutputSource(state.nodes[node.id]), value = workflowOutputValue(state, node.id, sources)
        return [node.id, { sourceId, output: projectOutput && sourceId
          ? projectModelDeliveryValue(value, sourceId, Math.max(1024, Math.floor(12000 / state.definition.nodes.length))) : value }] })) } : {}) }
}
