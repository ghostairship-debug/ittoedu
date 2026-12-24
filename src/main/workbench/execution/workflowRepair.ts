import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { WorkflowNode, WorkflowState } from '../../../shared/workbench/workflow'
import type { WorkflowRepairInput } from '../../../core/tools/WorkflowTools'
import { workflowTaskIdentity } from '../../../core/tools/WorkflowIntent'
import { serviceToolOutcome, toolFailed } from './executionOutcome'
import { isIndependentReadTool } from './ReadOnlyToolScheduler'
import { redirectWorkflowDependencies, reviseWorkflow, validateWorkflowState, workflowReplacementTarget } from './workflowGraph'

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
function unsafe(message: string): never { throw new Error(`Workflow repair: ${message}`) }

function knownReceipt(receipt: ExecutionToolRecord): void {
  if (receipt.state !== 'returned' || !receipt.result || receipt.observationFailure?.outcome === 'unknown'
    || serviceToolOutcome(receipt.call.name, receipt.result)?.status === 'unknown'
    || receipt.result.kind === 'error' && /outcome-unknown/.test(receipt.result.code))
    unsafe('original receipt is missing, pending or unknown; do not replay')
}

/** Consult the original Engine journal as well as the runtime-owned child manifest.
 * Script text and failure messages are never evidence that no tool effects occurred. */
function assertReadOnlyFailure(source: ExecutionRunRecord, receipt: ExecutionToolRecord): void {
  knownReceipt(receipt)
  if (!toolFailed(receipt.call.name, receipt.result) && !receipt.observationFailure)
    unsafe('the original tool has no confirmed failed receipt')
  if (isIndependentReadTool(receipt.call.name)) return
  if (receipt.call.name !== 'programmatic.execute') unsafe('only proven read-only failed checks can be replaced')
  const result = receipt.result!
  const data = result.kind === 'error' && result.code === 'programmatic-failed' ? result.data : undefined
  if (!object(data) || data.atomic !== false || !['failed', 'partial'].includes(String(data.status))
    || !object(data.read) || data.read.runId !== source.runId || data.read.callId !== receipt.callId
    || !Array.isArray(data.children) || !Array.isArray(data.failures))
    unsafe('the original programmatic child manifest is unavailable or not terminal')
  const prefix = `${receipt.callId}:ptc:`, children = new Map<string, Record<string, unknown>>()
  for (const child of data.children) {
    if (!object(child) || typeof child.callId !== 'string' || !child.callId.startsWith(prefix)
      || !/^[1-9]\d*$/.test(child.callId.slice(prefix.length)) || typeof child.name !== 'string'
      || !['completed', 'failed', 'cancelled'].includes(String(child.status))
      || !object(child.read) || child.read.runId !== source.runId || child.read.callId !== child.callId
      || children.has(child.callId)) unsafe('programmatic child identity or outcome is missing/unknown')
    children.set(child.callId, child)
  }
  for (const failure of data.failures) {
    if (!object(failure) || typeof failure.callId !== 'string' || !children.has(failure.callId)
      || children.get(failure.callId)!.name !== failure.name || typeof failure.code !== 'string'
      || failure.code === 'programmatic-child-unknown' || failure.code === 'tool-unknown' || /outcome-unknown/.test(failure.code))
      unsafe('programmatic child failure is not a known original outcome')
  }
  const journal = source.tools.filter(tool => tool.callId.startsWith(prefix))
  if (journal.some(tool => !children.has(tool.callId))) unsafe('programmatic journal contains an unaccounted child')
  for (const [callId, child] of children) {
    const matches = journal.filter(tool => tool.callId === callId)
    if (!matches.length && child.status === 'cancelled' && data.failures.some(failure => object(failure)
      && failure.callId === callId && failure.name === child.name && failure.code === 'programmatic-child-not-started')) continue
    if (matches.length !== 1 || matches[0].call.name !== child.name) unsafe('programmatic child journal is missing or ambiguous')
    const entry = matches[0]
    knownReceipt(entry)
    if (!entry.notInvokedReason && !isIndependentReadTool(entry.call.name))
      unsafe('programmatic check contains an invoked write, job or other non-read tool')
  }
}

/** A narrow failed-check delta. It never changes an old receipt, adopts an unrelated
 * parent call, grants capabilities, or retries a worker/mutation/unknown operation. */
export function repairWorkflowChecks(state: WorkflowState, input: WorkflowRepairInput,
  sources: ReadonlyMap<string, ExecutionRunRecord>): WorkflowState {
  const current = validateWorkflowState(state)
  if (current.definition.schemaVersion !== 2) unsafe('failed-check replacement requires isolated schemaVersion 2')
  if (current.revision !== input.revision) unsafe(`revision conflict: expected ${input.revision}, current ${current.revision}`)
  if (!Number.isSafeInteger(current.revision + 1)) unsafe('revision exceeds safe integer range')
  if (current.activeNodeId || Object.values(current.nodes).some(node => node.status === 'running'))
    unsafe('an admitted node still awaits its original receipt')
  const replacements = { ...current.replacements }, additions: WorkflowNode[] = [], repaired = new Set<string>()
  for (const repair of input.repairs) {
    let requested: string
    if ('task' in repair) {
      const task = current.definition.nodes.find(node => node.id === workflowTaskIdentity(repair.task))
      if (task?.kind !== 'worker' || task.label !== repair.task) unsafe(`unknown business task ${repair.task}`)
      requested = `${task.id}:check`
    } else requested = repair.node
    const id = workflowReplacementTarget(current, requested)
    const definition = current.definition.nodes.find(node => node.id === id), node = current.nodes[id]
    if (definition?.kind !== 'tool' || !node || node.status !== 'failed' || node.failureKind === 'unknown')
      unsafe('only an original failed tool check can be replaced')
    if (repaired.has(id)) unsafe('the same failed check was requested more than once')
    if ((definition.needs ?? []).some(dependency => current.nodes[dependency]?.status !== 'succeeded'))
      unsafe('the failed check must retain confirmed successful dependencies')
    const source = node.runId ? sources.get(node.runId) : undefined
    const receipts = source?.tools.filter(tool => tool.callId === node.callId) ?? []
    if (!source || receipts.length !== 1 || receipts[0].call.name !== definition.call.name)
      unsafe('the original failed tool receipt cannot be identified')
    assertReadOnlyFailure(source, receipts[0])
    const call = 'task' in repair ? repair.check : repair.call
    if (!isIndependentReadTool(call.name) && call.name !== 'programmatic.execute')
      unsafe('replacement must be a read or a programmatic check under the existing grant')
    const nextId = `repair:${workflowTaskIdentity(`${current.revision + 1}:${id}`).slice('task:'.length)}`
    if (current.nodes[nextId] || additions.some(node => node.id === nextId)) unsafe('replacement identity already exists')
    repaired.add(id); replacements[id] = nextId
    // This is an explicit correction of an already invoked check. Its original
    // condition passed; a newly skipped condition cannot discharge the failure.
    additions.push({ id: nextId, kind: 'tool', ...(definition.label ? { label: definition.label } : {}),
      ...(definition.needs ? { needs: [...definition.needs] } : {}), call: structuredClone(call) })
  }
  const definition = { ...current.definition, nodes: [...current.definition.nodes.map(node =>
    current.nodes[node.id].status === 'pending' ? redirectWorkflowDependencies(node, replacements) : node), ...additions] }
  const next = reviseWorkflow({ ...current, replacements }, definition, input.revision, input.reason)
  return validateWorkflowState({ ...next, replacements, status: 'running' })
}
