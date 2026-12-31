import { isNativeProjectFilename } from '../../../shared/nativeProjectFile'
import { proposedStoryboard, storyboardMessage } from '../../../shared/workbench/storyboardChat'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { ModelChatMessage, ModelJsonObject } from '../../../shared/workbench/modelProvider'
import type { ToolResult } from '../../../shared/workbench/tools'
import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import { USER_QUESTION_TOOL } from '../../../shared/workbench/userQuestion'
import { isViewObservationTool, type ViewObserveInput } from '../../../shared/workbench/viewObservation'
import { isBlockingPreviewAction, isBlockingPreviewRuntime } from '../../../shared/workbench/creationWorkflow'
import { completedViewActions, isHtmlActionTool, type ViewCheckInput, type ViewCheckReceipt } from '../../../core/tools/ViewActionTools'
import type { ActionReceiptFacts, ExportReceipt, ObservationResult, ObservationViewport, SaveReceipt } from '../../../shared/workbench/toolPorts'
import { agentFileMutationNames } from '../../../core/tools/AgentFileTools'
import { resolveJobArtifactSource } from '../../../core/tools/HostArtifactTools'
import { workflowArtifactSource } from './workflowArtifacts'
import { workflowPendingTargets } from './workflowPendingTargets'
import path from 'node:path'
import { ordinaryToolCapability, ordinaryToolEffect, ordinaryToolRoute } from '../../../core/tools/ordinaryTools'
import { isNativeAgentMessage } from '../../../core/tools/NativeTaskDelivery'
import { committedFact, currentExport, currentSave, exportFact, jobViewReceipt, knownApplication, operationFact, persistedFilePath, saveFact, savedSelection, serviceToolOutcome, toolFailed } from '../../../core/tools/modelToolResult'

export const committed = (result?: ToolResult): result is Extract<ToolResult, { kind: 'document-operation' }> =>
  result?.kind === 'document-operation' && (result.result.status === 'applied' || result.result.status === 'unchanged')

export const fileCreated = (name: string, result?: ToolResult): boolean => (name === 'file.create' || name === 'file.write'
  || name === 'office.importPptx' && serviceToolOutcome(name, result)?.status === 'saved') && result?.kind === 'read'
  && !!result.data && typeof result.data === 'object'
  && (result.data as { operation?: { status?: unknown } }).operation?.status === 'success'

/** Only a physical open can bind a path to a live document. */
export function fileOpened(tool: ExecutionToolRecord): boolean {
  if (tool.result?.kind !== 'read' || !tool.result.data || typeof tool.result.data !== 'object') return false
  const data = tool.result.data as { documentId?: unknown; path?: unknown; kind?: unknown }
  if (typeof data.documentId !== 'string' || !data.documentId || typeof data.path !== 'string') return false
  if (tool.call.name === 'file.open') return true
  return tool.call.name === 'file.read' && ordinaryToolRoute(tool.call.name, tool.call.input) === 'file'
    && (data.kind === 'glx-v2' || (tool.call.input as { detail?: unknown } | null)?.detail === 'object'
      && (data.kind === 'markdown' || data.kind === 'text'))
}

/** Durable host receipts identify a run's documents, including one created after an empty start. */
export function trustedRunDocumentIds(record: ExecutionRunRecord): string[] {
  const ids = new Set(record.input.documents.map(document => document.documentId))
  for (const tool of record.tools) {
    if (tool.state !== 'returned') continue
    if ((tool.call.name === 'write' || tool.call.name === 'patch') && tool.state === 'returned'
      && tool.result?.kind === 'read') for (const effect of tool.effectTargets ?? []) ids.add(effect.documentId)
    const receipt = committedFact(tool.call.name, tool.result)
    if (receipt) { ids.add(receipt.documentId); continue }
    const data = tool.result?.kind === 'read' && tool.result.data && typeof tool.result.data === 'object'
      ? tool.result.data as { documentId?: unknown; path?: unknown; kind?: unknown } : null
    if (!fileOpened(tool) && !fileCreated(tool.call.name, tool.result)) continue
    if (typeof data?.documentId === 'string' && data.documentId && typeof data.path === 'string') ids.add(data.documentId)
  }
  return [...ids]
}

/** Responses can put commentary and the final answer in the same completed
 * request. History retains both; a text artifact uses only the manuscript. */
export function textDeliveryBody(message: ModelChatMessage): string | null {
  // A refusal may have been included in the adapter's visible text. It isn't an authored edit.
  if (typeof message.refusal === 'string' && message.refusal.trim()) return null
  const native = message.nativeResponses
  if (native && typeof native === 'object' && !Array.isArray(native) && Array.isArray(native.output)) {
    const messages = native.output.filter((item): item is ModelJsonObject =>
      !!item && typeof item === 'object' && !Array.isArray(item) && item.type === 'message')
    if (messages.some(item => Array.isArray(item.content) && item.content.some(part =>
      part && typeof part === 'object' && !Array.isArray(part) && part.type === 'refusal'))) return null
    if (messages.some(item => item.phase === 'commentary' || item.phase === 'final_answer')) {
      const parts = messages.filter(item => item.phase === 'final_answer')
        .flatMap(item => Array.isArray(item.content) ? item.content : [])
      const text = parts.flatMap(part => part && typeof part === 'object' && !Array.isArray(part)
        && part.type === 'output_text' && typeof part.text === 'string' ? [part.text] : []).join('')
      return text.trim() ? text : null
    }
  }
  return typeof message.content === 'string' && message.content.trim() ? message.content : null
}

/** A confirmed host receipt belongs to the conversation, never to a text
 * deliverable or a model request. Keep the original journal position. */
export function deliveryReply(record: ExecutionRunRecord) {
  const index = record.deliveryReplyIndex
  if (index === undefined || record.status !== 'completed') return
  const message = record.messages[index]
  if (message?.role === 'assistant' && typeof message.content === 'string') return { index, text: message.content }
}

/** The last conversation request must have naturally ended this run. Process text,
 * previous-run context and interrupted/truncated attempts remain timeline facts. */
export function executionFinalReply(record: ExecutionRunRecord, delivery?: 'text'): string | null {
  if (!delivery && proposedStoryboard(record)) return storyboardMessage
  if (!['completed', 'partial'].includes(record.status)) return null
  const last = record.requests.at(-1)
  if (last?.kind === 'component-creation' && last.state === 'completed' && last.finishReason === 'stop')
    return delivery ? null : last.componentAnswer ?? null
  const request = record.requests.filter(value => value.kind === undefined).at(-1)
  if (!request || request.state !== 'completed' || request.finishReason !== 'stop'
    // A CLI can end with an actual answer after its reverse tool calls.
    || ((!record.brainExecutor || record.brainExecutor.kind === 'raw-model')
      && record.tools.some(tool => tool.origin !== 'host' && tool.requestId === request.requestId))) return null
  const index = request.assistantMessageIndex
  if (index === undefined || !Number.isSafeInteger(index) || index < record.initialMessageCount) return null
  // A local node's terminal answer belongs to its caller, even if resuming that caller was interrupted.
  if (record.tools.some(({ exploration, call }) => exploration && !(call.input as { wholeTask?: boolean })?.wholeTask
    && index >= exploration.fromMessage
    && index < (exploration.returnMessage ?? record.messages.length))) return null
  const message = record.messages[index]
  if (message?.role !== 'assistant' || Array.isArray(message.tool_calls) && message.tool_calls.length) return null
  if (delivery === 'text') return textDeliveryBody(message)
  return typeof message.content === 'string' && message.content.trim() ? message.content : null
}

export { serviceToolOutcome, toolFailed, type ServiceToolOutcome } from '../../../core/tools/modelToolResult'
const fileMutations = new Set<string>(agentFileMutationNames)

export function persistedToolWork(name: string, result?: ToolResult): boolean {
  if (internalAssembly(result)) return false
  const status = serviceToolOutcome(name, result)?.status
  return knownApplication(name, result) || fileCreated(name, result) || status === 'saved' || status === 'written' || status === 'draft-applied'
}
/** Only the file/artifact owner supplies this marker from the actual frozen root. */
const internalAssembly = (result?: ToolResult): boolean => result?.kind === 'read' && !!result.data
  && typeof result.data === 'object' && (result.data as { purpose?: unknown }).purpose === 'assembly'

/** Purpose describes an optional read, never authority or an exception for side effects. */
function optionalObservationFailure(tool: ExecutionToolRecord): boolean {
  if (tool.call.name !== 'view.observe' && tool.call.name !== 'html.observe') return false
  const input = tool.call.input
  if (!input || typeof input !== 'object' || !('purpose' in input) || input.purpose !== 'diagnostic') return false
  if (tool.observationFailure) return tool.observationFailure.outcome !== 'unknown'
  return tool.result?.kind === 'error' && ['observation-failed', 'service-unavailable', 'html-action-failed'].includes(tool.result.code)
}
const failedTool = (tool: ExecutionToolRecord) => !tool.notInvokedReason && (!!tool.observationFailure || toolFailed(tool.call.name, tool.result))
const unknownToolOutcome = (tool: ExecutionToolRecord) => tool.observationFailure?.outcome === 'unknown'
  || serviceToolOutcome(tool.call.name, tool.result)?.status === 'unknown'
  || tool.result?.kind === 'error' && /outcome-unknown/.test(tool.result.code)

/** An uncaught host runtime failure is distinct from a rejected/correctable
 * tool input. A later successful execution must recover this same operation. */
function unrecoveredRuntimeFailure(record: ExecutionRunRecord, tool: ExecutionToolRecord, index: number): boolean {
  if (tool.result?.kind !== 'error' || tool.result.code !== 'file-tool-runtime-failed') return false
  return !record.tools.slice(index + 1).some(later => {
    if (later.call.name !== tool.call.name || later.state !== 'returned' || failedTool(later)) return false
    const before = tool.call.input as { path?: unknown; target?: unknown; choice?: unknown } | null
    const after = later.call.input as { path?: unknown; target?: unknown; choice?: unknown } | null
    if (tool.call.name === 'file.reconcile') {
      const receipt = later.result?.kind === 'read' ? later.result.data as { status?: unknown; choice?: unknown } | null : null
      if (before?.choice !== after?.choice || receipt?.status !== 'reconciled' || receipt.choice !== before?.choice) return false
    }
    if (tool.effectPaths?.length && later.effectPaths?.length)
      return JSON.stringify(tool.effectPaths.map(pathKey).sort()) === JSON.stringify(later.effectPaths.map(pathKey).sort())
    if (typeof before?.path === 'string' && typeof after?.path === 'string') return pathKey(before.path) === pathKey(after.path)
    return typeof before?.target === 'string' && before.target === after?.target
  })
}

/** A receipt-backed clue for the existing remaining-goal reminder, not a new
 * permanent obligation. The author still judges which goal work is current. */
export function unrecoveredReconcileRuntimeFailure(record: ExecutionRunRecord): ExecutionToolRecord | undefined {
  return record.tools.findLast((tool, index) => !tool.notInvokedReason && tool.call.name === 'file.reconcile'
    && unrecoveredRuntimeFailure(record, tool, index))
}

/** Main's current settlement view; never changes or replaces the original receipt. */
export type SettledExecutionTool = ExecutionToolRecord & {
  /** Original journal owner when explicit task continuation combines receipts. */
  sourceRunId?: string
  /** A terminated ancestor's read will never finish; this is not a successful read. */
  retiredReadAttempt?: { verificationRequired: boolean }
  currentContentVerification?: { sourceDocumentId: string;
    observation: Awaited<ReturnType<DocumentToolGateway['verifyContentDiagnostics']>> }
}
/** Only the host creation receipt owns source diagnostics. The child's text,
 * a new file with the same name, or a later save cannot discharge them. */
export function verifiableContentDiagnostics(tool: SettledExecutionTool) {
  if (tool.origin !== 'host' || tool.call.name !== 'file.write' || tool.state !== 'returned' || tool.result?.kind !== 'read') return
  const data = tool.result.data as { kind?: string; documentId?: string; epoch?: string; operationId?: string; sourceDiagnostics?: string[] } | undefined
  if (data?.kind !== 'glx-v2' || !data.documentId || !data.epoch || !data.operationId || !data.sourceDiagnostics?.length) return
  return { documentId: data.documentId, epoch: data.epoch, operationId: data.operationId, issues: data.sourceDiagnostics }
}

export function currentSourceDiagnostics(tool: SettledExecutionTool): readonly string[] {
  const receipt = verifiableContentDiagnostics(tool)
  if (!receipt) return []
  const verified = tool.currentContentVerification
  return verified?.sourceDocumentId === receipt.documentId ? verified.observation.issues : receipt.issues
}

type PendingJob = { kind: 'image' | 'compute' | 'delegation'; id: string; requiresArtifactRead?: boolean }
export const delegationJobProducer = ({ call }: Pick<ExecutionToolRecord, 'call'>) =>
  ordinaryToolEffect(call.name, call.input) === 'delegation-job'
  || (call.name === 'delegate.agent' ? !isNativeAgentMessage(call.input)
    : ['delegate.resume', 'delegate.readonly', 'delegate.start', 'delegate.acp', 'workflow.interaction-review'].includes(call.name))
const artifactSave = ({ call }: ExecutionToolRecord) => call.name === 'artifact.save'
  || call.name === 'file.save' && !!call.input && typeof call.input === 'object' && 'source' in call.input
type JobObservation = {
  job: PendingJob
  receipt: ExecutionToolRecord
  data: { status?: unknown; terminal?: unknown; failure?: { outcome?: unknown }; snapshot?: { failure?: { outcome?: unknown } } }
}
function completionJobObservation(tool: ExecutionToolRecord): JobObservation | undefined {
  if (tool.result?.kind !== 'read' || tool.observationFailure) return
  const data = tool.result.data as JobObservation['data'] & { job?: unknown; jobId?: unknown; kind?: unknown; detail?: unknown } | null
  const id = data?.job ?? data?.jobId
  if (!data || typeof id !== 'string' || !id || data.detail === 'diagnostic') return
  const kind = tool.call.name === 'image.status' ? 'image' : jobViewReceipt(tool.call.name, data) && data.kind
  if (kind !== 'delegation' && kind !== 'compute' && kind !== 'image') return
  return { job: { kind, id, requiresArtifactRead: false }, receipt: tool, data }
}
const unknownJobEffect = (data: JobObservation['data']) =>
  data.failure?.outcome === 'unknown' || data.snapshot?.failure?.outcome === 'unknown'
const unknownJobStatus = (data: JobObservation['data']) => data.status === 'unknown' || unknownJobEffect(data)

function pendingJob(tool: ExecutionToolRecord, observation?: JobObservation): PendingJob | undefined {
  if (tool.result?.kind !== 'read') return
  // Only an owner status can be superseded. Unknown submissions, applications
  // and independent writes keep their own operation identities.
  if (observation?.data.status === 'unknown' && !unknownJobEffect(observation.data)) return observation.job
  if (serviceToolOutcome(tool.call.name, tool.result)?.status !== 'pending') return
  if (observation) return observation.job
  const data = tool.result.data as { job?: unknown }
  const delegation = delegationJobProducer(tool)
  if ((tool.call.name === 'image.generate' || tool.call.name === 'image.edit' || tool.call.name === 'compute.run' || delegation)
    && typeof data.job === 'string') return { kind: tool.call.name === 'compute.run' ? 'compute'
      : delegation ? 'delegation' : 'image', id: data.job,
      ...(tool.call.name === 'local.run' ? { requiresArtifactRead: !!(tool.call.input as { outputs?: string[] })?.outputs?.length } : {}) }
}
const jobArtifactRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** A reviewed canvas can request a named candidate without publishing it. Use the frozen graph
 * and its own sealed job receipt, never an edited graph, a filename in text or a missing save. */
function studioCandidateSealed(record: ExecutionRunRecord, launch: ExecutionToolRecord, pending: PendingJob): boolean {
  const graph = record.input.workflow, state = record.workflow
  if (!graph || !state || record.input.orchestration !== 'workflow' || pending.kind !== 'delegation'
    || launch.origin !== 'host' || launch.call.name !== 'delegate.agent') return false
  const producer = graph.nodes.find(node => state.nodes[node.id]?.callId === launch.callId
    && state.nodes[node.id]!.runId === ((launch as SettledExecutionTool).sourceRunId ?? record.runId))
  if (producer?.kind !== 'worker' || !producer.product || graph.nodes.some(node => node.id === producer.id + ':save')) return false
  const node = state.nodes[producer.id]!
  if (node.status !== 'succeeded' || node.jobId !== pending.id) return false
  const receipt = node.resultCallId ? record.tools.find(tool => tool.callId === node.resultCallId
    && ((tool as SettledExecutionTool).sourceRunId ?? record.runId) === (node.resultRunId ?? node.runId)) : launch
  if (receipt?.origin !== 'host' || receipt.state !== 'returned') return false
  try {
    return resolveJobArtifactSource(workflowArtifactSource(receipt.result, producer.product.file))?.job === pending.id
  } catch { return false }
}

function formalDocumentJobReceipt(tool: ExecutionToolRecord, observation?: JobObservation): string | false {
  if (tool.state !== 'returned' || tool.result?.kind !== 'read') return false
  const data = tool.result.data as { job?: unknown; jobId?: unknown; kind?: unknown; status?: unknown; terminal?: unknown;
    snapshot?: unknown; documentDelivery?: unknown; detail?: unknown } | null
  const documentJobView = observation?.job.kind === 'delegation'
  const documentDelegate = ['delegate.agent', 'delegate.resume'].includes(tool.call.name)
    && (data?.kind === undefined || data.kind === 'delegation')
  const job = data?.job ?? data?.jobId
  if ((documentJobView || documentDelegate)
    && data && typeof job === 'string' && data.status === 'ready'
    && data.terminal === true) {
    // HostJobView keeps its owner snapshot nested; direct delegate replies are flat.
    const owner = documentJobView && jobArtifactRecord(data.snapshot) ? data.snapshot : documentDelegate ? data : undefined
    const delivery = owner?.documentDelivery
    if (jobArtifactRecord(delivery) && typeof delivery.documentId === 'string' && typeof delivery.epoch === 'string'
      && ['committed', 'no-change'].includes(String(delivery.status)) && Array.isArray(delivery.commits)) return job
  }
  return false
}

/** The host review gate consumes the complete frozen readonly answer itself.
 * It is not a parent claim or an artifact merely mentioned in model text. */
function formalWorkflowReviewReceipt(tool: ExecutionToolRecord, record: ExecutionRunRecord): string | false {
  if (tool.origin !== 'host' || tool.state !== 'returned'
    || tool.call.name !== 'workflow.review-gate' || tool.result?.kind !== 'read') return false
  const input = jobArtifactRecord(tool.call.input) ? tool.call.input : undefined
  // New gates keep a graph reference so a deliberately skipped checker does
  // not skip the mechanical judgment too. Consume the same original receipt
  // here, including a recovered Job result, without copying or inventing proof.
  const node = typeof input?.replyNode === 'string' ? record.workflow?.nodes[input.replyNode] : undefined
  const sourceRun = node?.resultRunId ?? node?.runId
  const source = node?.status === 'succeeded' && sourceRun ? record.tools.find(value =>
    value.callId === (node.resultCallId ?? node.callId)
    && ((value as SettledExecutionTool).sourceRunId ?? record.runId) === sourceRun && value.state === 'returned') : undefined
  const launch = node?.callId && node.runId ? record.tools.find(value => value.callId === node.callId
    && ((value as SettledExecutionTool).sourceRunId ?? record.runId) === node.runId && value.state === 'returned') : undefined
  const launched = launch?.result?.kind === 'read' && jobArtifactRecord(launch.result.data) ? launch.result.data : undefined
  if (typeof input?.replyNode === 'string' && (source?.origin !== 'host' || launch?.origin !== 'host'
    || !['workflow.interaction-review', 'delegate.readonly'].includes(launch.call.name))) return false
  const original = source?.result
  const reply = typeof input?.replyNode === 'string' ? jobArtifactRecord(original) ? original : undefined
    : jobArtifactRecord(input?.reply) ? input.reply : undefined
  const data = reply?.kind === 'read' && jobArtifactRecord(reply.data) ? reply.data : undefined
  const owner = jobArtifactRecord(data?.snapshot) ? data.snapshot : data
  const candidate = jobArtifactRecord(input?.candidate) ? input.candidate : undefined
  const gate = jobArtifactRecord(tool.result.data) ? tool.result.data : undefined
  const hostReview = jobArtifactRecord(gate?.hostReview) ? gate.hostReview : undefined
  const job = data?.job ?? data?.jobId ?? owner?.jobId
  if (typeof job !== 'string' || typeof input?.replyNode === 'string' && (launched?.job ?? launched?.jobId) !== job) return false
  const consumedNative = owner?.executionKind === 'native' && typeof owner.childRunId === 'string'
    && hostReview?.childRunId === owner.childRunId && hostReview.jobId === job && hostReview.candidateId === candidate?.id
  return input?.mode === 'review'
    && (owner?.executionKind === 'readonly' || consumedNative) && owner?.status === 'ready' && owner.terminal === true
    && owner.candidateComplete === true && owner.stopped !== true && typeof owner.summary === 'string'
    && typeof candidate?.id === 'string' && gate?.candidateId === candidate.id
    && typeof gate.verdict === 'string' && ['pass', 'blocking', 'unverified'].includes(gate.verdict)
    && typeof gate.next === 'string' && ['accept', 'repair', 'stop'].includes(gate.next) && job
}

/** A GLX source tree is adopted by the physical creation, before project.edit
 * applies page metadata. The host's graph and the sealed job receipt identify
 * the exact entry. A filename in an ordinary file.write cannot settle a job. */
function glxProgramAdopted(tool: ExecutionToolRecord, record: ExecutionRunRecord): string | false {
  const state = record.workflow
  if (!state || tool.origin !== 'host' || tool.call.name !== 'file.write'
    || !tool.hostCreatedCourse || !fileCreated(tool.call.name, tool.result) || tool.result?.kind !== 'read') return false
  const data = tool.result.data as { kind?: string; operationId?: string; operations?: unknown[] }
  if (data.kind !== 'glx-v2' || !data.operationId || !data.operations?.length) return false
  const node = state.definition.nodes.find(n => state.nodes[n.id]?.callId === tool.callId)
  if (node?.kind !== 'tool' || node.call.name !== 'file.write' || state.nodes[node.id].status !== 'succeeded') return false
  const input = node.call.input as { manuscript?: { from?: { $artifact?: { node: string; name: string } } } }
  const artifact = input.manuscript?.from?.$artifact
  const producer = artifact && state.nodes[artifact.node]
  if (!producer || producer.status !== 'succeeded' || !producer.jobId) return false
  const sealed = record.tools.find(item => item.callId === (producer.resultCallId ?? producer.callId)
    && ((item as SettledExecutionTool).sourceRunId ?? record.runId) === (producer.resultRunId ?? producer.runId))
  if (sealed?.origin !== 'host' || sealed.state !== 'returned') return false
  try {
    return resolveJobArtifactSource(workflowArtifactSource(sealed.result, artifact.name))?.job === producer.jobId && producer.jobId
  } catch { return false }
}

type JobFacts = {
  latest?: JobObservation
  ready?: boolean
  failed?: boolean
  document?: boolean
  consumed?: boolean
  artifactRead?: boolean
}
type JobSettlement = { job: PendingJob; latest?: JobObservation; confirmed: boolean; settled: boolean; document: boolean }

/** Walk backwards so each launch or poll sees only later facts for its own
 * job. A terminal status settles a query, but does not read a worker's output. */
function jobSettlements(record: ExecutionRunRecord) {
  const index = new Map<string, JobFacts>()
  const results = new Map<ExecutionToolRecord, JobSettlement>()
  const facts = (kind: PendingJob['kind'], id: string) => {
    const key = kind + ':' + id
    let value = index.get(key)
    if (!value) index.set(key, value = {})
    return value
  }
  for (let i = record.tools.length - 1; i >= 0; i--) {
    const tool = record.tools[i]!
    if (tool.state !== 'returned' || tool.notInvokedReason || tool.result?.kind !== 'read') continue
    const observation = completionJobObservation(tool)
    const job = pendingJob(tool, observation)
    const document = formalDocumentJobReceipt(tool, observation)
    if (document) facts('delegation', document).document = true
    if (job) {
      const later = facts(job.kind, job.id)
      const needsRead = job.kind === 'delegation' && job.requiresArtifactRead !== false
      const confirmed = !!(later.document || later.consumed || (needsRead ? later.artifactRead : later.ready)
        || studioCandidateSealed(record, tool, job))
      const settled = !!later.failed || (observation && unknownJobStatus(observation.data) ? !!later.ready : confirmed)
      results.set(tool, { job, latest: later.latest, confirmed, settled, document: !!later.document })
    }
    if (observation) {
      const { job, data } = observation
      const current = facts(job.kind, job.id)
      // Another running poll cannot resolve an unknown status or undo a terminal receipt.
      if (!current.latest || !current.ready && !current.failed && !unknownJobStatus(current.latest.data)
        && (unknownJobStatus(data) || data.terminal === true)) current.latest = observation
      if (knownJobFailure(observation)) current.failed = true
      if (data.status === 'ready' && (data.terminal === true || tool.call.name === 'image.status')
        && !unknownJobStatus(data) && !toolFailed(tool.call.name, tool.result)) current.ready = true
      continue
    }
    const adopted = glxProgramAdopted(tool, record) || formalWorkflowReviewReceipt(tool, record)
    if (adopted) facts('delegation', adopted).consumed = true
    const data = tool.result.data as { status?: unknown; sourceKind?: unknown; sourceId?: unknown; job?: unknown; verifiedBytes?: unknown } | null
    if (artifactSave(tool) && data?.status === 'written' && typeof data.sourceId === 'string'
      && (data.sourceKind === 'image' || data.sourceKind === 'delegation' || data.sourceKind === 'compute')
      && !toolFailed(tool.call.name, tool.result)) {
      const separator = data.sourceId.indexOf('@')
      if (separator > 0) facts(data.sourceKind, data.sourceId.slice(0, separator)).consumed = true
    }
    if ((tool.call.name === 'delegate.read' || tool.call.name === 'file.read' && (tool.call.input as { source?: unknown })?.source === 'artifact')
      && data?.status === 'read' && data.verifiedBytes === true && typeof data.job === 'string' && !toolFailed(tool.call.name, tool.result))
      facts('delegation', data.job).artifactRead = true
  }
  return results
}
function knownJobFailure({ receipt, data }: JobObservation) {
  return (receipt.call.name === 'image.status' || data.terminal === true) && typeof data.status === 'string'
    && ['failed', 'cancelled', 'stopped', 'unapplied', 'unconfigured', 'not-configured', 'rejected'].includes(data.status)
    && !unknownJobStatus(data)
}

/** Actual running owner jobs only. A ready candidate may still need reading, but
 * it has no background operation to await and must not cause wait polling. */
export function runningExecutionJobs(record: ExecutionRunRecord): Array<{ kind: PendingJob['kind']; job: string; callId: string }> {
  const jobs = jobSettlements(record)
  const running = new Set<string>()
  return unresolvedFailures(record, jobs).flatMap(tool => {
    const pending = jobs.get(tool)
    if (!pending || unknownToolOutcome(tool)) return []
    const { job, latest } = pending
    const data = latest?.data ?? (tool.result?.kind === 'read' ? tool.result.data as JobObservation['data'] : undefined)
    if (!data || data.terminal === true || data.status !== 'preparing' && data.status !== 'running') return []
    const key = job.kind + ':' + job.id
    if (running.has(key)) return []
    running.add(key)
    return [{ kind: job.kind, job: job.id, callId: tool.callId }]
  })
}

function jobOf(tool: ExecutionToolRecord): string | null {
  if (!tool.call.name.startsWith('build.')) return null
  const input = tool.call.input
  if (input && typeof input === 'object' && typeof (input as { job?: unknown }).job === 'string') return (input as { job: string }).job
  const result = tool.result
  if (tool.call.name === 'build.create' && result?.kind === 'read' && result.data && typeof result.data === 'object'
    && typeof (result.data as { job?: unknown }).job === 'string') return (result.data as { job: string }).job
  return null
}

function importedJobs(record: ExecutionRunRecord): Set<string> {
  return new Set(record.tools.flatMap(tool => tool.call.name === 'build.import' && committed(tool.result) && jobOf(tool)
    ? [jobOf(tool)!] : []))
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, child]) => [key, stable(child)]))
  return value
}
type ObservationSize = { viewport?: ObservationViewport; coverage?: { viewport?: ObservationViewport };
  observationScope?: { viewport?: ObservationViewport } }
function observedViewport(data: ObservationSize) {
  return data.coverage?.viewport ?? data.viewport ?? data.observationScope?.viewport
}
function sameObservedTarget(failed: ExecutionToolRecord, later: ExecutionToolRecord): boolean {
  if (!(isViewObservationTool(failed.call.name) ? isViewObservationTool(later.call.name)
    : failed.call.name === 'html.observe' && (later.call.name === 'html.observe' || later.call.name === 'view.observe'))
    || later.state !== 'returned' || failedTool(later) || later.result?.kind !== 'read') return false
  const receipt = (tool: ExecutionToolRecord) => tool.result?.kind === 'read' && tool.result.data && typeof tool.result.data === 'object'
    ? tool.result.data as ObservationSize & { identity?: Partial<ObservationResult['identity']>
      image?: { resourceId?: unknown }; readyState?: string; errors?: { level: string }[] } : null
  const before = receipt(failed), after = receipt(later)
  if (typeof after?.identity?.documentId !== 'string' || after.errors?.some(error => error.level === 'error')) return false
  const previous = before && observedViewport(before), current = observedViewport(after)
  if (before && (previous?.width !== current?.width || previous?.height !== current?.height)) return false
  if (before?.identity) {
    const from = before.identity, to = after.identity
    if (from.documentId !== to.documentId || from.epoch !== to.epoch || from.locationId !== to.locationId
      || (from.stateId ?? null) !== (to.stateId ?? null)
      || from.revision !== undefined && !(typeof to.revision === 'number' && to.revision >= from.revision)) return false
    // A corrected page can prove it loaded without sending a screenshot.
    if (before.errors?.some(error => error.level === 'error') && !before.image)
      return after.readyState === 'complete' && after.errors?.every(error => error.level === 'warning') === true
    return typeof after.image?.resourceId === 'string'
  }
  return !before?.errors?.some(error => error.level === 'error') && typeof after.image?.resourceId === 'string'
    && !!failed.effectTargets?.length && !!later.effectTargets?.length
    && JSON.stringify(stable(failed.effectTargets)) === JSON.stringify(stable(later.effectTargets))
}
const delivered = (tool: ExecutionToolRecord) => !failedTool(tool) && !internalAssembly(tool.result)
  && (knownApplication(tool.call.name, tool.result) || fileCreated(tool.call.name, tool.result)
    || tool.result?.kind === 'read' && (tool.call.name === 'file.read' || tool.call.name === 'material.read'
      || tool.call.name === 'image.generate' && (tool.result.data as { status?: unknown })?.status === 'ready'
      || tool.call.name === 'image.edit' && (tool.result.data as { status?: unknown })?.status === 'ready'
      || serviceToolOutcome(tool.call.name, tool.result)?.status === 'saved'
      || serviceToolOutcome(tool.call.name, tool.result)?.status === 'written'
      || fileMutations.has(tool.call.name)))

/** Only calls still in flight or with an unconfirmed original external effect
 * are unfinished operations. Definite rejections remain in the audit history. */
export function unresolvedToolFailures(record: ExecutionRunRecord): ExecutionToolRecord[] {
  return unresolvedFailures(record, jobSettlements(record))
}
function unresolvedFailures(record: ExecutionRunRecord, jobs: ReadonlyMap<ExecutionToolRecord, JobSettlement>) {
  return record.tools.filter((tool,index)=>{
    const retired = (tool as SettledExecutionTool).retiredReadAttempt
    if (retired) return retired.verificationRequired && !record.tools.slice(index+1).some(later=>sameObservedTarget(tool,later))
    if(tool.call.name===USER_QUESTION_TOOL||tool.call.name==='task.note'||tool.call.name==='task.finish'||tool.call.name==='workflow') return false
    if(tool.notInvokedReason)return false
    // Dispatch checkpoints 'executing' first. A stopped queue entry never reached the tool.
    if (record.status === 'stopped' && tool.state === 'pending' && !tool.result && !tool.observationFailure) return false
    if(tool.state!=='returned'||tool.observationFailure?.outcome==='unknown')return true
    const pending = jobs.get(tool)
    if (!pending && unknownToolOutcome(tool)) return true
    // Required visual verification remains unfinished until the same displayed state is observed successfully.
    if(tool.observationFailure&&(isViewObservationTool(tool.call.name)||tool.call.name==='html.observe')
      &&!optionalObservationFailure(tool)&&!record.tools.slice(index+1).some(later=>sameObservedTarget(tool,later)))return true
    if (pending) return !pending.settled
    return serviceToolOutcome(tool.call.name,tool.result)?.status==='pending'
  })
}

interface NewFileDeliveryFact { documentId: string; label: string; path?: string; revision: number | null; savedRevision: number | null }
const pathKey = (value: string) => value.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()
/** Explicitly adopting the compared disk version withdraws the former local draft.
 * This is a current owner fact, not evidence that the withdrawn draft was saved. */
function adoptedDiskFact(tool: ExecutionToolRecord): { documentId: string; epoch: string; revision: number; path: string } | null {
  if (tool.call.name !== 'file.reconcile' || tool.state !== 'returned' || tool.result?.kind !== 'read') return null
  const data = tool.result.data as Record<string, unknown> | null
  return data?.status === 'reconciled' && data.choice === 'disk' && data.dirty === false
    && typeof data.documentId === 'string' && typeof data.epoch === 'string' && typeof data.path === 'string'
    && typeof data.revision === 'number' && Number.isSafeInteger(data.revision)
    ? data as { documentId: string; epoch: string; revision: number; path: string } : null
}
function matchesSaveBinding(record: ExecutionRunRecord, saved: NonNullable<ReturnType<typeof saveFact>>, createdPath?: string): boolean {
  const binding = record.documentBindings?.[deliveryDocumentId(record, saved.documentId)]
  if (binding) {
    if (typeof saved.epoch === 'string' && binding.epoch !== saved.epoch) return false
    // The persistence owner carries the proved save revision through a formal rename/Save As.
    // Its current location must not invalidate a historical receipt for those same saved bytes.
    if (binding.savedRevision >= saved.savedRevision!) return true
    return typeof saved.path !== 'string' || pathKey(binding.path) === pathKey(saved.path)
  }
  return !createdPath || !saved.path || pathKey(createdPath) === pathKey(saved.path)
}
/** Settlement receipts count; a created path alone does not prove subsequent edits reached that file. */
export function newFileDeliveryFacts(record: ExecutionRunRecord): NewFileDeliveryFact[] {
  const facts = new Map<string, NewFileDeliveryFact>()
  for (const tool of record.tools) {
    const adopted = adoptedDiskFact(tool)
    if (adopted) {
      const fact = facts.get(deliveryDocumentId(record, adopted.documentId))
      if (fact) { fact.revision = adopted.revision; fact.savedRevision = adopted.revision }
    }
    const data = tool.result?.kind === 'read' && tool.result.data && typeof tool.result.data === 'object'
      ? tool.result.data as Record<string, unknown> : null
    if (fileCreated(tool.call.name, tool.result) && typeof data?.documentId === 'string') {
      const documentId = deliveryDocumentId(record, data.documentId)
      const currentPath = record.documentBindings?.[documentId]?.path ?? (typeof data.path === 'string' ? data.path : undefined)
      const label = currentPath ? currentPath.split(/[\\/]/).at(-1)! : documentId
      if (!facts.has(documentId)) facts.set(documentId, { documentId,
        label: label.slice(0, 160), ...(currentPath ? { path: currentPath } : {}), revision: null, savedRevision: null })
    }
    const mutation = operationFact(tool.call.name, tool.result)
      ?? (fileMutations.has(tool.call.name) && data?.documentResult && typeof data.documentResult === 'object'
        ? data.documentResult as Record<string, unknown> : null)
    if (mutation?.status === 'applied' && typeof mutation.documentId === 'string'
      && typeof mutation.revision === 'number' && Number.isSafeInteger(mutation.revision)) {
      const fact = facts.get(deliveryDocumentId(record, mutation.documentId))
      if (fact) fact.revision = mutation.revision
    }
    const saved = saveFact(tool.call.name, tool.result)
    if (saved) {
      const documentId = deliveryDocumentId(record, saved.documentId)
      // A terminal delivery for an input document shares the created-file freshness check.
      // An ordinary earlier save never requires saving subsequent intentional editor changes.
      if (tool.call.name === 'task.delivery' && !facts.has(documentId)
        && trustedRunDocumentIds(record).some(id => deliveryDocumentId(record, id) === documentId)
        && matchesSaveBinding(record, saved)) {
        const path = record.documentBindings?.[documentId]?.path ?? saved.path
        facts.set(documentId, { documentId, label: (path?.split(/[\\/]/).at(-1) ?? documentId).slice(0, 160),
          ...(path ? { path } : {}), revision: saved.currentRevision, savedRevision: null })
      }
      const fact = facts.get(documentId)
      if (fact && matchesSaveBinding(record, saved, fact.path)) {
        fact.savedRevision = saved.savedRevision!
        if (saved.dirty) fact.revision = saved.currentRevision
      }
    }
  }
  for(const fact of facts.values()){
    const current=(record as SettledExecutionRun).currentDocuments?.[fact.documentId]
    // A written companion webpage completes a particular saved pair. A later
    // human edit is not another instruction to save the user's live draft.
    if (current && fact.savedRevision != null && record.tools.some(tool => {
      const pair = writtenCompanion(record, tool)
      return pair && pair.documentId === fact.documentId && pair.epoch === current.epoch
        && pair.exportedRevision === fact.savedRevision
    })) continue
    if(current&&(current.dirty||current.revision>0))fact.revision=Math.max(fact.revision??0,current.revision)
  }
  return [...facts.values()]
}
const unconfirmedSave = (fact: NewFileDeliveryFact) => fact.revision !== null
  && (fact.savedRevision === null || fact.savedRevision < fact.revision)

const imageProducer = (name: string) => ['image.generate', 'image.edit', 'image.fetch'].includes(name)

/** Historic and workflow receipts can survive changes to the live model catalog. */
function requestedOutput(tool: ExecutionToolRecord) {
  if (tool.notInvokedReason || tool.call.name === 'programmatic.execute') return false
  const { name, input } = tool.call
  if (name === 'delegate.agent' && isNativeAgentMessage(input)) return false
  const capability = ordinaryToolCapability(name)
  if (capability) return capability !== 'read' && ordinaryToolEffect(name, input) !== 'job-cancel'
  if (imageProducer(name) || fileMutations.has(name) || artifactSave(tool)) return true
  if (delegationJobProducer(tool)) return name !== 'delegate.readonly' && name !== 'workflow.interaction-review'
  if (name === 'office.inspect'
    || name === 'asset.search' || name === 'media.discover') return false
  return tool.result?.kind === 'document-operation' || !!tool.writeScopes?.length
    || /^(?:office|asset|media|text)\./.test(name)
    || ['html.update', 'project.edit', 'mcp.invoke'].includes(name)
}

function hasConfirmedOutput(record:ExecutionRunRecord, jobs = jobSettlements(record)):boolean {
  return record.tools.some(tool=>persistedToolWork(tool.call.name,tool.result)
    ||imageProducer(tool.call.name)&&delivered(tool))
    ||record.tools.some(tool => jobs.get(tool)?.confirmed)
}
export function hasConfirmedWork(record: ExecutionRunRecord): boolean {
  return hasConfirmedOutput(record)||record.tools.some(tool => delivered(tool) || tool.state === 'returned' && tool.result?.kind === 'read'
    && ['read', 'inspect', 'context.read'].includes(tool.call.name))
}

export function hasUnresolvedToolFailure(record: ExecutionRunRecord): boolean {
  return executionCompletionIssues(record).length > 0
}

/** Current Session facts are an ephemeral host view, never a new grant or receipt. */
export interface SettledExecutionRun extends ExecutionRunRecord {
  tools: SettledExecutionTool[]
  /** Proved by the saved GLX binding for settlement and advisory document binding. */
  continuationDocumentIds?: ReadonlyMap<string, string>
  currentDocuments?: Record<string, { epoch: string; revision: number; dirty: boolean; htmlPath?: string; filePath?: string; fileVersion?: string }>
}
function deliveryDocumentId(record: ExecutionRunRecord, documentId: string): string {
  return (record as SettledExecutionRun).continuationDocumentIds?.get(documentId) ?? documentId
}
function currentRevision(record:ExecutionRunRecord,documentId:string,epoch?:string):number {
  documentId = deliveryDocumentId(record, documentId)
  const current=(record as SettledExecutionRun).currentDocuments?.[documentId]
  if(current&&(!epoch||current.epoch===epoch))return current.revision
  return Math.max(0,...record.tools.flatMap(tool=>{
    // A closed document may have a newer version proved only by a later save/export.
    const receipt = saveFact(tool.call.name, tool.result) ?? exportFact(tool.call.name, tool.result)
    if (receipt && deliveryDocumentId(record, receipt.documentId) === documentId
      && (!epoch || receipt.epoch === epoch)) return [receipt.currentRevision]
    const fact=committedFact(tool.call.name,tool.result)
    const scopes=[...tool.effectTargets??[],...tool.writeScopes??[]].filter(scope=>deliveryDocumentId(record,scope.documentId)===documentId&&scope.epoch)
    return fact&&deliveryDocumentId(record,fact.documentId)===documentId&&(!epoch||!scopes.length||scopes.some(scope=>scope.epoch===epoch))?[fact.revision]:[]
  }))
}
function deliveryDocument(record:ExecutionRunRecord,tool:ExecutionToolRecord):string|undefined {
  const fact=saveFact(tool.call.name,tool.result)??exportFact(tool.call.name,tool.result)
  if(fact)return deliveryDocumentId(record,fact.documentId)
  // Re-export can be refused before dispatch, when there is no effect target.
  if(tool.call.name==='document.export'&&tool.hostExpectedDocument)
    return deliveryDocumentId(record,tool.hostExpectedDocument.documentId)
  if(tool.effectTargets?.length===1)return deliveryDocumentId(record,tool.effectTargets[0]!.documentId)
  const documents=[...new Set(trustedRunDocumentIds(record).map(id=>deliveryDocumentId(record,id)))]
  return documents.length===1?documents[0]:undefined
}
export function deliveryPath(record:ExecutionRunRecord,value:string):string {
  const normalized=value.replace(/\\/g,'/')
  const absolute=/^(?:[a-z]:\/|\/)/i.test(normalized)?normalized:
    (record.input.workspaceRoot?record.input.workspaceRoot.replace(/\\/g,'/')+'/'+normalized:normalized)
  return pathKey(path.posix.normalize(absolute))
}

function exportPaths(receipt: ExportReceipt) {
  return [receipt.path, ...receipt.files?.map(file => file.path) ?? []]
    .filter((name): name is string => typeof name === 'string' && !!name)
}

/** Match the same live document and binding for both ordinary deliveries and named workflow gaps. */
function currentDocumentExport(record: ExecutionRunRecord, fact: ExportReceipt) {
  const id = deliveryDocumentId(record, fact.documentId)
  const current = (record as SettledExecutionRun).currentDocuments?.[id]
  const binding = record.documentBindings?.[id]
  return currentExport(fact) && fact.exportedRevision! >= currentRevision(record, fact.documentId, fact.epoch)
    && (!binding || binding.epoch === fact.epoch && binding.savedRevision <= fact.exportedRevision!)
    && (!current || current.epoch === fact.epoch)
}
/** Only a started library fragment hands goals back. Discovery and later graph control
 * calls may contain options, but they never establish delivery obligations. */
export function workflowHandoffGoals(record: ExecutionRunRecord) {
  if (!record.workflow) return
  for (const tool of record.tools) {
    if (tool.origin === 'host' || tool.call.name !== 'workflow' || tool.result?.kind !== 'read') continue
    const receipt = tool.result.data as { status?: string; gaps?: { index: number; goal: string; targetFile?: string }[] } | null
    if (receipt?.status === 'running' && receipt.gaps?.length) return receipt.gaps
  }
}

function missingHandoffFiles(record: ExecutionRunRecord) {
  if (record.workflow?.status !== 'completed') return []
  // A human adjustment is not itself a cancellation. Keep named deliverables
  // when the author explicitly resumes the same plan. A revised plan owns its own targets.
  const changes = record.steering?.filter(item => !item.senderRunId).length ?? 0
  if (changes && (record.workflow.reviewedInput?.steeringCount !== changes || record.workflow.revision > 1)) return []
  const targets = workflowHandoffGoals(record)?.flatMap(gap => gap.targetFile ? [gap.targetFile] : [])
  if (!targets?.length) return []
  const saved = new Set<string>()
  for (const tool of record.tools) {
    const name = persistedFilePath(tool)
    if (name) saved.add(deliveryPath(record, name))
    const exported = exportFact(tool.call.name, tool.result)
    if (exported && currentDocumentExport(record, exported))
      for (const file of exportPaths(exported)) saved.add(deliveryPath(record, file))
  }
  return targets.filter(name => !saved.has(deliveryPath(record, name)))
}

function terminalDelivery(tool: ExecutionToolRecord) {
  return tool.call.name === 'task.delivery' || tool.call.name === 'task.finish'
}
function deliveryInput(tool:ExecutionToolRecord):{format?:string;destination?:string}|null {
  const input=tool.call.input as {format?:string;destination?:string;delivery?:{format?:string;destination?:string}}|null
  return tool.call.name==='task.finish'?input?.delivery??null:input
}
export function writtenCompanion(record: ExecutionRunRecord, tool: ExecutionToolRecord) {
  if (tool.origin === 'host') return boundExportReceipt(record, tool)
}
export function boundExportReceipt(record: ExecutionRunRecord, tool: ExecutionToolRecord) {
  const expected = tool.hostExpectedDocument
  if (tool.call.name !== 'document.export' || !expected) return
  const receipt = exportFact(tool.call.name, tool.result), input = deliveryInput(tool)
  if (receipt?.status === 'written' && receipt.documentId === expected.documentId && receipt.epoch === expected.epoch
    && receipt.exportedRevision === expected.revision && receipt.format === input?.format
    && receipt.path && input.destination && deliveryPath(record, receipt.path) === deliveryPath(record, input.destination))
    return receipt
}
export { savedSelection }

type RecordedSave = { tool: SettledExecutionTool; index: number; fact: SaveReceipt }

/** An ordinary file save proves its current bound file. A project or a host-selected
 * save retains its own delivery contract, even if its bytes match another file. */
function currentFileSave(record: SettledExecutionRun, request: SettledExecutionTool, entry?: RecordedSave) {
  if (!entry || entry.tool.call.name !== 'file.save' || entry.tool.origin === 'host'
    || entry.tool.sourceRunId !== request.sourceRunId) return
  const { fact } = entry, current = record.currentDocuments?.[fact.documentId]
  const bound = current?.htmlPath ?? current?.filePath
  if (!fact.path || !fact.epoch || !currentSave(fact) || record.documentBindings?.[fact.documentId]
    || isNativeProjectFilename(fact.path) || fact.currentRevision < currentRevision(record, fact.documentId, fact.epoch)
    || current && (current.dirty || current.epoch !== fact.epoch || current.revision !== fact.currentRevision
      || bound && deliveryPath(record, bound) !== deliveryPath(record, fact.path))) return
  return fact
}

export function rejectedExport(request: ExecutionToolRecord) {
  if ((request.call.name !== 'document.export' && request.call.name !== 'task.delivery')
    || request.result?.kind !== 'error' || request.result.code !== 'delivery-rejected') return
  const rejected = request.result.data as ExportReceipt | undefined
  if (rejected?.status !== 'rejected' || !rejected.format) return
  const destination = deliveryInput(request)?.destination
  return { destination: typeof destination === 'string' ? destination : undefined, reason: request.result.message,
    offlineConflict: rejected.format === 'html-offline' && rejected.destinationConflict === true }
}

export function rejectedSaveAs(request: ExecutionToolRecord) {
  if (request.origin === 'host' || request.call.name !== 'file.save' || request.result?.kind !== 'error'
    || request.result.code !== 'delivery-rejected') return
  const destination = deliveryInput(request)?.destination
  const rejected = request.result.data as SaveReceipt | undefined
  if (typeof destination === 'string' && destination && rejected?.status === 'rejected') return { destination, rejected }
}

/** Settle a refused Save As from actual file receipts. A later save by the
 * destination's own document proves the requested copy only at the same version. */
function resolvedSaveAs(record: SettledExecutionRun, request: SettledExecutionTool, saves: RecordedSave[]) {
  const refusal = rejectedSaveAs(request)
  if (!refusal || request.sourceRunId && request.sourceRunId !== record.runId) return
  const { destination, rejected } = refusal
  if (typeof rejected.dirty !== 'boolean' || !rejected.epoch || !Number.isSafeInteger(rejected.currentRevision)
    || rejected.documentId !== deliveryDocument(record, request)) return

  const index = record.tools.indexOf(request)
  const latest = saves.findLast(item => item.fact.documentId === rejected.documentId)
  const saved = currentFileSave(record, request, latest)
  if (!latest || !saved?.path || saved.epoch !== rejected.epoch || saved.currentRevision < rejected.currentRevision) return
  const kept = deliveryPath(record, saved.path), refused = deliveryPath(record, destination)
  if (kept === refused) return
  const target = saves.findLast(item => item.index > index && item.fact.path && deliveryPath(record, item.fact.path) === refused)
  const savedInPlaceAfter = latest.index > index && !deliveryInput(latest.tool)?.destination
  // Only a later in-place save of that exact dirty draft proves the fallback.
  // A later write at the refused path rules out calling it unwritten.
  if (rejected.dirty) {
    if (target || !savedInPlaceAfter || saved.currentRevision !== rejected.currentRevision) return
    return { saved, destination, settled: false }
  }
  const copy = currentFileSave(record, request, target)
  if (copy && copy.documentId !== saved.documentId && saved.currentRevision === rejected.currentRevision
    && saved.fileVersion && saved.fileVersion === copy.fileVersion) return { saved, destination, settled: true }

  // Without a proved copy, only the same export's abandoned destination can be retired.
  if (!savedInPlaceAfter) return { saved, destination, settled: false }
  const exports = record.tools.slice(0, index).filter(tool => tool.call.name === 'document.export'
    && tool.origin !== 'host' && tool.sourceRunId === request.sourceRunId)
  const output = exports.map(tool => exportFact(tool.call.name, tool.result))
    .findLast(fact => fact?.path && deliveryPath(record, fact.path) === kept)
  if (!output || !currentExport(output)) return { saved, destination, settled: false }
  const sameOutput = exports.some(tool => {
    const target = deliveryInput(tool)?.destination
    if (typeof target !== 'string' || deliveryPath(record, target) !== refused
      || tool.result?.kind !== 'error' || tool.result.code !== 'delivery-rejected') return false
    const other = tool.result.data as ExportReceipt | undefined
    return other?.status === 'rejected' && output.documentId === other.documentId && output.epoch === other.epoch
      && output.format === other.format && output.exportedRevision === other.currentRevision
  })
  return { saved, destination, settled: sameOutput }
}

// An author can replace a generated HTML page with an independently written
// page. Its own live binding and save prove the new delivery, never a re-export.
function directHtmlReplacement(record: SettledExecutionRun, tool: SettledExecutionTool) {
  if (tool.call.name !== 'document.export' || tool.origin === 'host'
    || tool.sourceRunId && tool.sourceRunId !== record.runId) return
  const exported = exportFact(tool.call.name, tool.result)
  if (!exported?.path || exported.format !== 'html-offline' || exported.status !== 'written'
    || exported.files?.length || currentDocumentExport(record, exported)) return
  const source = record.currentDocuments?.[exported.documentId]
  if (!source || source.dirty || source.epoch !== exported.epoch) return
  const target = deliveryPath(record, exported.path)
  const later = record.tools.slice(record.tools.indexOf(tool) + 1)
  const save = later.findLast(t => {
    const fact = saveFact(t.call.name, t.result)
    return fact?.path && deliveryPath(record, fact.path) === target
  })
  if (!save || save.call.name !== 'file.save' || save.origin === 'host' || save.sourceRunId !== tool.sourceRunId) return
  const saved = saveFact(save.call.name, save.result)
  if (!saved?.fileVersion || !currentSave(saved) || saved.documentId === exported.documentId) return
  const live = record.currentDocuments?.[saved.documentId]
  if (!live?.htmlPath || live.dirty || live.epoch !== saved.epoch || deliveryPath(record, live.htmlPath) !== target
    || live.fileVersion !== 'sha256:' + saved.fileVersion) return
  const replaced = later.slice(0, later.indexOf(save)).some(t => {
    if (t.call.name !== 'file.write' || t.origin === 'host' || t.sourceRunId !== tool.sourceRunId) return false
    const edit = committedFact(t.call.name, t.result)
    return edit?.documentId === saved.documentId && edit.status === 'applied' && edit.revision <= saved.savedRevision!
  })
  if (replaced) return exported
}

// One produce call can deliver several originals. Only its first file owns
// the provider call. Host siblings must trace back to that exact delegation.
export function isProductionWrite(record: Partial<Pick<ExecutionRunRecord, 'requests' | 'messages'>> & {
  tools: readonly ExecutionToolRecord[]
}, tool: ExecutionToolRecord): boolean {
  if (tool.call.name !== 'file.write' && tool.call.name !== 'file.patch') return false
  let owner: ExecutionToolRecord | undefined = tool
  if (tool.origin === 'host') {
    const parentId = /^(.+):part:\d+$/.exec(tool.callId)?.[1]
    if (!parentId) return false
    owner = record.tools.find(t => !t.origin && t.requestId === tool.requestId
      && t.callId === parentId && (t.call.name === 'file.write' || t.call.name === 'file.patch'))
  }
  if (!owner?.providerCallId) return false
  const index = record.requests?.find(r => r.requestId === tool.requestId)?.assistantMessageIndex
  const actions = index === undefined ? undefined : record.messages?.[index]?.tool_calls
  return Array.isArray(actions) && actions.some(action => jobArtifactRecord(action) && action.id === owner.providerCallId
    && jobArtifactRecord(action.function) && action.function.name === 'produce')
}

// Count only a rejected delivery, never a superseded or unknown operation.
function rejectedProductionPath(record: ExecutionRunRecord, tool: ExecutionToolRecord) {
  if (tool.notInvokedReason || tool.result?.kind !== 'error' || unknownToolOutcome(tool)) return
  const { name, input } = tool.call
  if (!jobArtifactRecord(input)) return
  if (!tool.origin && name === 'produce' && tool.result.code === 'production-incomplete' && typeof input.to === 'string') return input.to
  if (typeof input.path === 'string' && isProductionWrite(record, tool)) return input.path
}

// A previous successful sibling (e.g. a stylesheet) says nothing about a
// specific output refused because its reference changed during generation.
function pendingSourceWrites(record: ExecutionRunRecord): ExecutionCompletionIssue[] {
  const pending = new Map<string, ExecutionCompletionIssue>()
  const mixed = new Set(record.tools.filter(tool => tool.revisionDelivery?.members).map(tool => tool.requestId))
  for (const tool of record.tools) {
    const rejected = rejectedProductionPath(record, tool)
    if (rejected && tool.result?.kind === 'error') {
      pending.set(deliveryPath(record, rejected), { name: tool.call.name, status: 'unsaved',
        code: 'source-write-pending', callId: tool.callId, requestId: tool.requestId,
        message: rejected + ' 本次交付未完成。' + tool.result.message })
    } else if (tool.result?.kind === 'error' && tool.result.code === 'pinned-source-changed') {
      const file = (tool.call.input as { path?: string }).path
      if (file) pending.set(deliveryPath(record, file), { name: 'file.write', status: 'unsaved',
        code: 'source-write-pending', callId: tool.callId, requestId: tool.requestId,
        message: file + ' 未创建，固定材料已变化或不可读取。' })
    } else if (mixed.has(tool.requestId) && tool.call.name === 'file.write' && toolFailed(tool.call.name, tool.result)
      && (tool.call.input as { mode?: string })?.mode === 'create' && tool.effectPaths?.length === 1) {
      const file = tool.effectPaths[0]!
      const reason = tool.result?.kind === 'error' ? tool.result.message : serviceToolOutcome(tool.call.name, tool.result)?.message
      pending.set(deliveryPath(record, file), { name: 'file.write', status: 'unsaved',
        code: 'source-write-pending', callId: tool.callId, requestId: tool.requestId,
        message: file + ' 未创建。' + (reason ?? '') })
    } else if (pending.size) {
      const file = persistedFilePath(tool)
      if (file) pending.delete(deliveryPath(record, file))
    }
  }
  return [...pending.values()]
}

// The handle expires on save. Recover its control from the observation which
// supplied it, never from the replacement page or a later retry.
function priorControl(record: ExecutionRunRecord, before: number, handle: string) {
  for (let i = before - 1; i >= 0; i--) {
    const tool = record.tools[i]!
    if (tool.result?.kind !== 'read' || !(isViewObservationTool(tool.call.name) || isHtmlActionTool(tool.call.name))) continue
    type Frame = Pick<ObservationResult, 'elements'>
    const data = tool.result.data as (Frame & { fullObservation?: Frame }) | null
    const elements = data?.fullObservation?.elements ?? data?.elements
    const control = elements?.find(element => element.handle === handle)
    if (!control || !elements) continue
    const { label, within } = control, role = control.role || control.tag
    const peers = elements.filter(element => element.label === label && (element.role || element.tag) === role
      && element.within === within)
    return { label, role, within, index: peers.indexOf(control), count: peers.length }
  }
}

function coversViewport(wanted: ObservationViewport | undefined, requested: ObservationViewport | undefined,
  observed: ObservationViewport | undefined) {
  const matches = (size?: ObservationViewport) => size?.width === wanted?.width && size?.height === wanted?.height
  return !wanted || (!requested || matches(requested)) && matches(observed)
}

function coversRevisionCheck(request: unknown, action: ViewCheckInput, receipt: ViewCheckReceipt, ownReview: boolean,
  record: ExecutionRunRecord, before: number, retry: ExecutionToolRecord) {
  const wanted = request as Partial<ViewCheckInput> | null
  // Only an explicit final frame is a delivery obligation. A successful
  // action or an image from an earlier step cannot supply that frame.
  if (wanted?.detail === 'final') {
    const last = receipt.steps.at(-1)
    if (!last || last.index !== action.steps.length - 1 || last.result.kind !== 'read'
      || !(last.result.data as Partial<ObservationResult> | null)?.image?.resourceId) return false
  }
  // Omitting a size can reuse an existing viewport. The action receipt,
  // including the viewport before each step, establishes which one was used.
  if (wanted?.viewport && (!receipt.steps.length || receipt.steps.length !== action.steps.length
    || receipt.steps.some(step => !coversViewport(wanted.viewport, action.viewport, step.viewport)))) return false
  if (ownReview) return true
  const same = (a: unknown, b: unknown) => JSON.stringify(stable(a)) === JSON.stringify(stable(b))
  if (!Array.isArray(wanted?.steps) || wanted.steps.length !== action.steps.length
    || wanted.frames && !same(wanted.frames, action.frames)) return false
  return wanted.steps.every((step, i) => {
    if (!step?.target || typeof step.target !== 'object') return false
    const { target, expect, ...operation } = step
    const { target: actual, expect: observed, ...performed } = action.steps[i]!
    if (!same(operation, performed) || expect && !same(expect, observed)) return false
    if (same(target, actual)) return true
    const selected = receipt.steps[i]?.target
    if ('handle' in target) {
      const original = priorControl(record, before, target.handle)
      // A legacy request without its observation can still have a verified
      // explicit outcome. An arbitrary applied click supplies no such evidence.
      if (!original) return !!expect && receipt.steps[i]?.expectation?.status === 'matched'
      if (selected?.label !== original.label || selected.role !== original.role || selected.within !== original.within) return false
      // A handle can pick the second of several identically named buttons.
      // Only a new pre-action observation can establish that same occurrence.
      if ('handle' in actual) {
        const current = priorControl(record, record.tools.indexOf(retry), actual.handle)
        if (current) return same(original, current)
      }
      return original.count === 1
    }
    return selected?.label === target.label && (!target.role || target.role === selected.role)
      && (!target.within || target.within === selected.within)
  })
}

export function deliveryObservation(request: unknown): request is ViewObserveInput & { path: string } {
  return !!request && typeof request === 'object' && 'path' in request && !('steps' in request)
}

function reviewedVersion(tool: ExecutionToolRecord) {
  if ((tool.call.name === 'view.check' || tool.call.name === 'view.observe') && tool.result?.kind === 'read')
    return (tool.result.data as { reviewedFileVersion?: string } | null)?.reviewedFileVersion
}

// The author journals write + run together, but dispatches run after the
// host export. Reorder only the settlement slice, keeping sibling checks in order.
function orderDeferredChecks(record: ExecutionRunRecord, later: ExecutionToolRecord[], target: string, documentId: string) {
  for (let i = later.length - 2; i >= 0; i--) {
    const check = later[i]!
    const version = reviewedVersion(check)
    if (!version || check.origin === 'host') continue
    const action = check.call.input as ViewCheckInput
    if (!('path' in action) || deliveryPath(record, action.path) !== target) continue
    const index = later.findIndex((tool, j) => {
      if (j <= i || tool.requestId !== check.requestId) return false
      const receipt = boundExportReceipt(record, tool)
      return receipt?.format === 'html-offline' && currentExport(receipt) && receipt.fileVersion === version
        && deliveryDocumentId(record, receipt.documentId) === documentId && !!receipt.path && deliveryPath(record, receipt.path) === target
    })
    if (index < 0) continue
    later.splice(i, 1)
    later.splice(index, 0, check)
  }
}

// An existing entry can be repaired with a patch after create was refused.
// Its open-document edit is recoverable, but only the save proves persistence.
function retryEntryPath(record: ExecutionRunRecord, tool: ExecutionToolRecord, index: number) {
  if (tool.call.name !== 'file.write' && tool.call.name !== 'file.patch') return
  const file = persistedFilePath(tool)
  if (file) return file
  const edit = committedFact(tool.call.name, tool.result)
  const path = tool.result?.kind === 'read' && (tool.result.data as { path?: string } | null)?.path
  if (!path || !edit || edit.documentId !== tool.revisionDelivery?.documentId) return
  const saved = record.tools.some((candidate, i) => {
    if (i <= index || candidate.call.name !== 'file.save' || candidate.notInvokedReason) return false
    const fact = saveFact(candidate.call.name, candidate.result)
    return fact?.documentId === edit.documentId && currentSave(fact) && fact.savedRevision! >= edit.revision
      && !!fact.path && deliveryPath(record, fact.path) === deliveryPath(record, path) && matchesSaveBinding(record, fact)
  })
  if (saved) return path
}

// A write may have been applied even when its requested follow-up was never
// dispatched. Only later receipts can settle that intent, never a chat reply.
export function revisionDeliveryIssues(record: ExecutionRunRecord): ExecutionCompletionIssue[] {
  const pending = new Map<string, ExecutionCompletionIssue>()
  for (const [index, patch] of record.tools.entries()) {
    const intent = patch.revisionDelivery
    if (!intent || patch.notInvokedReason) continue
    // Movie outputs have independent operation ids. Use the journal scope
    // of this submission, not the author's request id or the current tab.
    if (intent.format) {
      const end = record.tools.findIndex((tool, i) => i > index && !!tool.revisionDelivery && !tool.notInvokedReason)
      const steps = record.tools.slice(index + 1, end < 0 ? undefined : end)
      for (const [format, destination] of [[intent.format, intent.destination], ['playback-html', intent.playback]] as const) {
        if (!destination) continue
        const target = deliveryPath(record, destination)
        const key = JSON.stringify([intent.documentId, target, format])
        const written = steps.some(tool => {
          const result = writtenCompanion(record, tool)
          return result?.format === format && !!result.path && result.documentId === intent.documentId
            && deliveryPath(record, result.path) === target
            && (!intent.playbackSourceVersion || result.playbackSourceVersion === intent.playbackSourceVersion)
        })
        if (written) pending.delete(key)
        else pending.set(key, { name: patch.call.name, status: 'unverified', code: 'revision-delivery-pending',
          callId: patch.callId, requestId: patch.requestId, receiptCallId: patch.callId,
          message: '尚未确认交付 ' + destination + '。' })
      }
      continue
    }
    // A refused creation has no document yet. Bind it only to a later saved
    // submission of this same entry and output, then check its actual export.
    const retry = !intent.documentId && intent.path && intent.destination && patch.call.name === 'file.write'
      ? record.tools.find((tool, i) => {
        const next = tool.revisionDelivery
        if (i <= index || tool.notInvokedReason || !next?.documentId || !next.destination) return false
        const file = retryEntryPath(record, tool, i)
        return file && deliveryPath(record, file) === deliveryPath(record, intent.path)
          && deliveryPath(record, next.path) === deliveryPath(record, intent.path)
          && deliveryPath(record, next.destination) === deliveryPath(record, intent.destination!)
      }) : undefined
    const source = retry ?? patch
    // An explicit re-export owns its own check and receipt. There is no
    // preceding edit or separate host export in this case.
    const reexport = source.call.name === 'document.export'
    const paired = reexport ? source : record.tools.find(t => t.origin === 'host' && t.callId === source.callId + ':export')
    const companion = paired && boundExportReceipt(record, paired)
    const destination = intent.reuseDestination ? paired && deliveryInput(paired)?.destination : intent.destination
    const target = deliveryPath(record, destination ?? intent.path)
    const label = destination ?? (intent.reuseDestination ? '原离线目标' : intent.path)
    const sourceId = source.revisionDelivery?.documentId
    if (!sourceId) {
      pending.set(JSON.stringify([null, deliveryPath(record, intent.path), target]), {
        name: patch.call.name, status: 'unverified', code: 'revision-delivery-pending',
        callId: patch.callId, requestId: patch.requestId, receiptCallId: patch.callId,
        message: '尚未确认交付入口，未确认导出 ' + label + '。',
      })
      continue
    }
    const documentId = deliveryDocumentId(record, sourceId)
    const delivered = companion && currentExport(companion) && companion.documentId === sourceId
      && companion.path && deliveryPath(record, companion.path) === target
    const creating = patch.call.name === 'file.write'
    const later = record.tools.slice(reexport ? index : (retry ? record.tools.indexOf(retry) : index) + 1)
    const missing: string[] = []
    const required = new Set(creating || intent.preserveDraft ? [] : [documentId])
    // After assembly the exact open members are known. Independent edits in
    // the same response are not save requests. Keep old journals readable.
    if (intent.members) {
      for (const id of intent.members) required.add(deliveryDocumentId(record, id))
    } else for (const sibling of record.tools) {
      if (sibling.requestId !== patch.requestId || sibling.call.name !== 'file.patch') continue
      const edit = committedFact(sibling.call.name, sibling.result)
      if (edit) required.add(deliveryDocumentId(record, edit.documentId))
    }
    let exported = !destination && !intent.reuseDestination
    const requests: unknown[] = intent.check === undefined ? [] : Array.isArray(intent.check) ? intent.check : [intent.check]
    // Deferred calls retain their original order relative to one another.
    // Moving the export ahead of a success must not put it after a later error.
    let checks = requests.map(request => {
      const id = (request as { failedCallId?: string } | null)?.failedCallId
      const after = id ? record.tools.findIndex(t => t.callId === id) : undefined
      return { request, after }
    })
    if (checks.length && destination) orderDeferredChecks(record, later, target, documentId)
    let exportedVersion: ExportReceipt['fileVersion']
    for (const tool of later) {
      const saved = saveFact(tool.call.name, tool.result)
      if (saved && currentSave(saved) && matchesSaveBinding(record, saved)) {
        const id = deliveryDocumentId(record, saved.documentId)
        const live = (record as SettledExecutionRun).currentDocuments?.[id]
        // The host exports only after this batch's exact saves have succeeded.
        // A subsequent human draft does not undo those saves or request new ones.
        const expected = tool.hostExpectedDocument
        const savedForExport = delivered && tool.origin === 'host' && expected
          && expected.documentId === saved.documentId && expected.epoch === saved.epoch && expected.revision === saved.savedRevision
          && tool.callId === source.callId + (id === documentId ? ':deliver' : ':save:' + saved.documentId)
        if (savedForExport || (!live || !live.dirty && live.epoch === saved.epoch) && saved.savedRevision! >= currentRevision(record, id, saved.epoch))
          required.delete(id)
      }
      const output = exportFact(tool.call.name, tool.result)
      // A completed host delivery belongs to that batch's pinned revision.
      // A later save alone never asks for the reader to be regenerated.
      if (destination && output && output.format === 'html-offline' && deliveryDocumentId(record, output.documentId) === documentId
        && (tool === paired && delivered || currentDocumentExport(record, output))
        && exportPaths(output).some(file => deliveryPath(record, file) === target)) {
        exported = true
        exportedVersion = output.fileVersion
      }
      if (!checks.length || !exported) continue
      // A passed action on a replacement at the same path is not a review
      // of the delivered page, even if the host scheduled it automatically.
      if (exportedVersion && reviewedVersion(tool) !== exportedVersion || tool.observationFailure) continue
      const reviewedAt = record.tools.indexOf(tool)
      const tooEarly = (after?: number) => after !== undefined && (after < 0 || reviewedAt <= after)
      if (tool.call.name === 'view.observe' && tool.result?.kind === 'read' && !tool.observationFailure
        && exportedVersion && !required.size && deliveryObservation(tool.call.input)
        && deliveryPath(record, tool.call.input.path) === target) {
        const data = tool.result.data as ObservationResult
        const size = observedViewport(data)
        const action = tool.call.input
        checks = checks.filter(({ request, after }) => tooEarly(after) || !deliveryObservation(request)
          || !coversViewport(request.viewport, action.viewport, size)
          || request.detail !== 'state' && !data.image?.resourceId)
        continue
      }
      const check = viewCheckReceipt(tool)
      if (!check || !(check.status === 'passed' || exportedVersion && completedViewActions(check))) continue
      // Its own successful review remains a fact about this delivery, even
      // after a later edit starts a different review on the next revision.
      const action = tool.call.input as ViewCheckInput
      const ownReview = tool.origin === 'host' && tool.callId === patch.callId + ':revisit'
      if (!ownReview) {
        if (required.size) continue
        const before = check.steps[0]?.before
        if (destination) {
          if (!('path' in action) || deliveryPath(record, action.path) !== target) continue
        } else if (!before || deliveryDocumentId(record, before.documentId) !== documentId
          || before.revision !== currentRevision(record, before.documentId, before.epoch)) continue
      }
      checks = checks.filter(({ request, after }) => tooEarly(after)
        || !coversRevisionCheck(request, action, check, ownReview && request === intent.check, record, after ?? index, tool))
    }
    if (required.size) missing.push('保存本批原件')
    if (!exported) missing.push('导出 ' + label)
    if (checks.length) missing.push('实测 ' + label)
    if (missing.length) pending.set(JSON.stringify([documentId, target, missing]), {
      name: patch.call.name, status: 'unverified', code: 'revision-delivery-pending', documentId,
      callId: patch.callId, requestId: patch.requestId, receiptCallId: patch.callId,
      message: (reexport ? '重导后' : creating ? '新建后' : '局改后') + '尚未确认完成' + missing.join('、') + '。',
    })
  }
  return [...pending.values()]
}

/** Delivery obligations use the final typed intent and actual save/export facts,
 * not the sequence of content-writing attempts which led to that result. */
function deliveryCompletionIssues(record: SettledExecutionRun): ExecutionCompletionIssue[] {
  const issues = [...pendingSourceWrites(record), ...revisionDeliveryIssues(record)]
  // The publication owner supplies a concrete destination and immutable source
  // version. This is an output obligation, independently of intermediate calls.
  const publications=new Map<string,{tool:ExecutionToolRecord;status:string;path:string}>()
  for(const tool of record.tools){
    if(!artifactSave(tool)||tool.result?.kind!=='read')continue
    const data=tool.result.data as {sourceKind?:unknown;sourceId?:unknown;path?:unknown;version?:unknown;status?:unknown}|null
    if(!data||![data.sourceKind,data.sourceId,data.path,data.version,data.status].every(value=>typeof value==='string'))continue
    const identity=JSON.stringify([data.sourceKind,data.sourceId,pathKey(data.path as string),data.version])
    // Create-only publication receipts are durable facts. A later known rejection
    // cannot unwrite the same output; unknown effects still block independently.
    if(publications.get(identity)?.status!=='written')
      publications.set(identity,{tool,status:data.status as string,path:data.path as string})
  }
  for(const publication of publications.values())if(publication.status!=='written')
    issues.push({name:publication.tool.call.name,status:'unverified',callId:publication.tool.callId,receiptCallId:publication.tool.callId,
      requestId:publication.tool.requestId,message:publication.path+' 的指定来源版本尚未确认实际写入'})
  const saves: RecordedSave[] = []
  const requiredSaves = new Map<string, { request: SettledExecutionTool; index: number; documentId?: string; target?: string; bound: boolean }>()
  for (const [index, request] of record.tools.entries()) {
    const fact = saveFact(request.call.name, request.result)
    if (fact) saves.push({ tool: request, index, fact })
    const input = deliveryInput(request)
    const ordinary = ['file.save', 'project.save'].includes(request.call.name) && !artifactSave(request)
      && !currentSave(fact) && !savedSelection(request)
    if (!ordinary && !(terminalDelivery(request) && input && !input.format)) continue
    const documentId = deliveryDocument(record, request)
    const target = typeof input?.destination === 'string' ? deliveryPath(record, input.destination) : undefined
    const key = JSON.stringify([documentId, target])
    // Report the latest attempt once. Ordinary retries cannot withdraw a previously bound destination.
    const bound = terminalDelivery(request) || request.origin === 'host' || !!requiredSaves.get(key)?.bound
    requiredSaves.set(key, { request, index, documentId, target, bound })
  }
  for (const { request, index, documentId, target, bound } of requiredSaves.values()) {
    const alternate = !bound && resolvedSaveAs(record, request, saves)
    if (alternate) {
      if (!alternate.settled) issues.push({ name: 'project.save', status: 'unsaved', documentId: alternate.saved.documentId,
        savedPath: alternate.saved.path,
        callId: request.callId, receiptCallId: request.callId, requestId: request.requestId,
        message: `当前稿已保存到 ${alternate.saved.path}，另存目标 ${alternate.destination} 被拒，未写入。` })
      continue
    }
    const input = deliveryInput(request)
    // A published revision may still have been replaced on disk before a rejected refresh.
    const rejected = request.result?.kind === 'error' && request.result.code === 'delivery-rejected'
    const actual=saves.findLast(({fact,index: savedAt})=>(!rejected || savedAt > index)
      &&documentId!==undefined&&deliveryDocumentId(record,fact.documentId)===documentId
      &&(!target||typeof fact.path==='string'&&deliveryPath(record,fact.path)===target))?.fact
    const current=documentId?(record as SettledExecutionRun).currentDocuments?.[documentId]:undefined
    if (['file.save', 'project.save'].includes(request.call.name) && record.tools.slice(index + 1).some(tool => {
      const adopted = adoptedDiskFact(tool)
      return adopted && deliveryDocumentId(record, adopted.documentId) === documentId
    })) continue
    if(actual&&currentSave(actual)&&matchesSaveBinding(record,actual)
      &&actual.savedRevision!>=currentRevision(record,actual.documentId,actual.epoch)
      &&(!current||current.epoch===actual.epoch&&current.dirty===false))continue
    issues.push({name:'project.save',status:'unsaved',...(documentId?{documentId}:{}),message:
      (typeof input?.destination === 'string' ? input.destination : '目标文档')+' 的当前版本尚未确认保存并处于已保存状态'})
  }
  // A second destination is not a refresh of the first. A rejected intermediate
  // attempt may still be superseded by a successful alternative for that format.
  const exports = record.tools.flatMap((tool, order) => {
    const input = deliveryInput(tool)
    if (tool.call.name !== 'document.export' && !(terminalDelivery(tool) && input?.format)) return []
    const documentId = deliveryDocument(record, tool)
    const exported = exportFact(tool.call.name, tool.result)
    const format = input?.format ?? exported?.format ?? 'html-offline'
    const destination = typeof input?.destination === 'string' ? input.destination : exported?.path
    const target = destination && deliveryPath(record, destination)
    return [{ tool, order, documentId, format, destination, target, exported, refusal: rejectedExport(tool),
      key: JSON.stringify([documentId, format, target]) }]
  })
  const requests = new Map<string, typeof exports[number]>()
  const lastAttempts = new Map<string, typeof exports[number]>()
  const requiredTargets = new Set<string>()
  for (const request of exports) {
    const group = JSON.stringify([request.documentId, request.format])
    const prior = lastAttempts.get(group)
    if (!prior || !terminalDelivery(prior.tool)) lastAttempts.set(group, request)
    // A destination obligation comes from a bound operation, never from chat text.
    const required = terminalDelivery(request.tool)
      || request.tool.hostExpectedDocument && (request.tool.origin === 'host'
        || request.refusal && !request.refusal.offlineConflict)
    if (required) requiredTargets.add(request.key)
    // A refused refresh supersedes the old success for this exact destination.
    if (required || request.exported?.status === 'written' || request.refusal && request.target)
      requests.set(request.key, request)
  }
  for (const request of lastAttempts.values()) if (!requests.has(request.key)) requests.set(request.key, request)
  for (const { tool, order, documentId, format, destination, target, key, refusal: rejected } of requests.values()) {
    if (writtenCompanion(record, tool)) continue
    const actual = exports.findLast(({ exported: fact, order: writtenAt }) => fact?.status === 'written'
      && (!rejected || writtenAt > order)
      && deliveryDocumentId(record, fact.documentId) === documentId && fact.format === format
      && (!target || exportPaths(fact).some(filename => deliveryPath(record, filename) === target)))?.exported
    if (actual && currentDocumentExport(record, actual)) continue
    if (directHtmlReplacement(record, tool)) continue
    const output = destination ? format + ' ' + destination : format
    const refusal = !actual && rejected
    // A replacement name can retire an ordinary refused attempt, never a
    // mandated destination or a different output that was already requested.
    if (refusal && target && !requiredTargets.has(key) && tool.result?.kind === 'error' && tool.origin !== 'host') {
      const failed = tool.result.data as ExportReceipt
      const next = exports.find(item => item.order > order && item.documentId === documentId
        && item.format === format && !item.refusal)
      const replacement = next?.exported
      if (next && next.tool.origin !== 'host' && next.tool.sourceRunId === tool.sourceRunId
        && replacement && replacement.epoch === failed.epoch && replacement.exportedRevision === failed.currentRevision
        && currentDocumentExport(record, replacement)
        && !exports.some(item => item.order < order && item.key === next.key && item.exported?.status === 'written')) continue
    }
    const message = refusal ? (destination ? '未导出“' + destination + '”。' : '未导出文件。') + refusal.reason
      : output + ' 尚未确认真实写入目标路径并匹配当前文档版本'
    issues.push({name:'task.delivery',status:'unverified',...(documentId?{documentId}:{}),
      ...(refusal && tool.hostExpectedDocument && !refusal.offlineConflict && { code: 'revision-delivery-pending' }),
      callId:tool.callId,receiptCallId:tool.callId,requestId:tool.requestId,message})
  }
  return issues
}

export interface ExecutionCompletionIssue {
  callId?: string; name: string; status: 'pending' | 'unknown' | 'failed' | 'unverified' | 'unsaved'; message: string
  /** A deterministic unmet contract, derived from the original tool receipt. */
  code?: string
  requestId?: string; receiptCallId?: string
  documentId?: string
  /** A confirmed in-place save already reported alongside a rejected copy. */
  savedPath?: string
  job?: string; kind?: 'image' | 'compute' | 'delegation'
}

export function viewCheckReceipt(tool: ExecutionToolRecord): ViewCheckReceipt | undefined {
  if (tool.call.name !== 'view.check' || tool.state !== 'returned' || tool.result?.kind !== 'read') return undefined
  const check = (tool.result.data as { check?: ViewCheckReceipt } | null)?.check
  return Array.isArray(check?.steps) ? check : undefined
}

/** A later result must exercise the same check, not merely arrive at the same page. */
function requiredInteractionIssues(record: ExecutionRunRecord): ExecutionCompletionIssue[] {
  if (record.frozenReview) return []
  const pending = new Map<string, { revision: number; issue?: ExecutionCompletionIssue }>()
  for (const tool of record.tools) for (const step of viewCheckReceipt(tool)?.steps ?? []) {
    const checkInput = tool.call.input as ViewCheckInput | null
    const input = checkInput?.steps?.[step.index]
    const before = step.before
    const target = step.target
    if (!input?.expect || !before || !target || !step.viewport) continue
    const key = JSON.stringify(stable([before.documentId, before.epoch, before.locationId, before.stateId ?? null,
      step.viewport, step.tool, target, input.expect, input.action === 'input' ? input.value : null]))
    const result = step.result
    const action = (result.kind === 'read' || result.kind === 'error')
      ? (result.data as { actionReceipt?: ActionReceiptFacts } | null)?.actionReceipt : undefined
    if ((pending.get(key)?.revision ?? -1) > before.revision) continue
    if (checkInput?.purpose === 'required' && isBlockingPreviewAction(action, step.expectation?.status)) {
      pending.set(key, { revision: before.revision, issue: {
        name: '必要交互', status: 'unverified', code: 'preview-expectation-unmet', callId: tool.callId,
        receiptCallId: tool.callId, requestId: tool.requestId, documentId: before.documentId,
        message: `${target.label} 的第 ${step.index + 1} 步尚未取得预期结果（${action?.reason ?? step.expectation?.actual ?? '原动作回执'}）。按已确认使用路径核对预期；若证实存在缺陷，只修复并复验这一步。`,
      } })
    } else if (action?.application === 'applied' && action.observation === 'complete' && step.expectation?.status === 'matched') {
      pending.set(key, { revision: before.revision })
    }
  }
  return [...pending.values()].flatMap(value => value.issue ? [value.issue] : [])
}

/** Only the latest actual observation of the same document/location can replace
 * a runtime failure. A later write or a screenshot with no runtime facts cannot. */
function runtimeObservationIssues(record: ExecutionRunRecord, diagnosticOnly: boolean): ExecutionCompletionIssue[] {
  type Observation = ObservationResult
  const latest = new Map<string, { tool: ExecutionToolRecord; data: Observation; required: boolean }>()
  const hasFailure = (data: Observation) => data.runtimeDiagnostics?.some(isBlockingPreviewRuntime) === true
  for (const tool of record.tools) {
    if (!isViewObservationTool(tool.call.name) || tool.state !== 'returned' || tool.result?.kind !== 'read') continue
    const batch = viewCheckReceipt(tool)
    const results = batch ? [batch.initial, ...batch.steps.map(step => step.result)] : [tool.result]
    for (const result of results) {
      const data = result?.kind === 'read' ? result.data as Observation | null : null
      if (!data?.identity || !Array.isArray(data.runtimeDiagnostics)) continue
      const viewport = observedViewport(data)
      const key = JSON.stringify([data.identity.documentId, data.identity.epoch, data.identity.locationId,
        data.identity.stateId ?? null, viewport?.width, viewport?.height])
      const previous = latest.get(key)
      // A delayed or narrower capture cannot retire evidence from another version or viewport.
      if (previous && data.identity.revision < previous.data.identity.revision) continue
      const optional = (tool.call.input as { purpose?: unknown } | null)?.purpose === 'diagnostic'
      const required = !record.frozenReview && (!optional || !!(previous?.required && hasFailure(previous.data)))
      latest.set(key, { tool, data, required })
    }
  }
  return [...latest.values()].flatMap(({ tool, data, required }) => {
    return (data.runtimeDiagnostics ?? []).filter(value => (value.status === 'failed' || value.status === 'partial')
      && (required && isBlockingPreviewRuntime(value)) !== diagnosticOnly).map(value => ({
      name: '组件运行', status: 'unverified' as const, callId: tool.callId, receiptCallId: tool.callId,
      requestId: tool.requestId, documentId: data.identity.documentId,
      message: `文档版本 ${data.identity.revision} 的对象 ${value.instanceId} ${value.status === 'failed' ? '当前输入未成功运行' : '存在局部运行失败'}：${value.issues.map(issue => issue.message).join('；')}。`
        + (required && isBlockingPreviewRuntime(value) ? '只核对受影响对象的实际表现。' : '按实际画面和必要操作判断影响。'),
    }))
  })
}

/** Known failures are warnings; they never erase or rewrite the original records. */
export function executionAuditWarnings(record:ExecutionRunRecord):ExecutionCompletionIssue[] {
  const jobs = jobSettlements(record)
  const unresolved=new Set(unresolvedFailures(record, jobs))
  const warnings=record.tools.filter(tool=>{
    if(tool.state!=='returned'||unresolved.has(tool)||!failedTool(tool)
      ||tool.call.name===USER_QUESTION_TOOL||tool.call.name==='task.finish')return false
    return !jobs.get(tool)?.document
  }).map((tool):ExecutionCompletionIssue=>({
      name:tool.call.name,status:'failed',callId:tool.callId,requestId:tool.requestId,receiptCallId:tool.callId,
      message:tool.observationFailure?.message??(tool.result?.kind==='error'?tool.result.message:serviceToolOutcome(tool.call.name,tool.result)?.message??'中间操作未成功；原回执保留')
    }))
  for (const tool of record.tools) {
    const prior = directHtmlReplacement(record, tool)
    if (prior) warnings.push({ name: tool.call.name, status: 'unverified', callId: tool.callId, requestId: tool.requestId,
      receiptCallId: tool.callId, message: `${prior.path} 已直接改写并保存。原导出仅对应源稿版本 ${prior.exportedRevision}，未确认按当前源稿重新导出。` })
  }
  for (const tool of record.tools) for (const message of currentSourceDiagnostics(tool))
    warnings.push({ name: tool.call.name, status: 'unverified', callId: tool.callId, requestId: tool.requestId, receiptCallId: tool.callId, message })
  for (const tool of record.tools) if (serviceToolOutcome(tool.call.name, tool.result)?.status === 'applied-with-diagnostics')
    warnings.push({ name: tool.call.name, status: 'unverified', callId: tool.callId,
      requestId: tool.requestId, receiptCallId: tool.callId,
      message: serviceToolOutcome(tool.call.name, tool.result)!.message })
  const latestVisual=new Map<string,NonNullable<ExecutionRunRecord['visualAnalyses']>[number]>()
  for(const analysis of record.visualAnalyses??[])latestVisual.set(analysis.source,analysis)
  for(const analysis of latestVisual.values())if(analysis.status==='vision-unavailable')
    warnings.push({name:'视觉分析',status:'unverified',message:analysis.source+'：'+(analysis.reason??'原来源尚未完成视觉分析')})
  if(record.failure?.code==='vision-unavailable')warnings.push({name:'视觉分析',status:'unverified',message:record.failure.message})
  warnings.push(...runtimeObservationIssues(record, true))
  return warnings
}
export function executionExitDecision(record:ExecutionRunRecord):{
  status:'continue'|'partial'|'completed';remaining:ExecutionCompletionIssue[];continuable:ExecutionCompletionIssue[];warnings:ExecutionCompletionIssue[]
}{
  const remaining=executionCompletionIssues(record),warnings=executionAuditWarnings(record)
  // Known rejection, missing verification and unsaved output remain actionable
  // facts. They cannot decide that the model has exhausted the user's goal.
  const continuable=remaining.filter(issue => issue.code !== 'workflow-target-blocked')
  return {status:continuable.length?'continue':remaining.length?'partial':'completed',remaining,continuable,warnings}
}

/** A terminal generation failure requires explicit recovery after the Engine's policy is exhausted.
 * Queue and UI consume this fact rather than maintaining a second provider-kind allowlist. */
export function terminalModelFailure(record: ExecutionRunRecord) {
  if (!['failed', 'partial', 'interrupted'].includes(record.status)) return undefined
  return record.requests.filter(request => request.kind === undefined).at(-1)?.failure
}

/** Ending the loop is distinct from proving complete delivery. These are derived
 * from the original receipts; a terminal failed job never becomes a successful one. */
export function executionCompletionIssues(record: ExecutionRunRecord): ExecutionCompletionIssue[] {
  const jobs = jobSettlements(record)
  const unresolved = unresolvedFailures(record, jobs)
  const currentJobs = new Set<string>()
  const issues: ExecutionCompletionIssue[] = []
  for (const tool of unresolved) {
    const pending = jobs.get(tool)
    if (pending) {
      const key = pending.job.kind + ':' + pending.job.id
      if (currentJobs.has(key)) continue
      currentJobs.add(key)
    }
    let receipt = tool
    let status: ExecutionCompletionIssue['status'] = unknownToolOutcome(tool) ? 'unknown'
      : tool.state !== 'returned' ? 'pending' : tool.observationFailure ? 'unverified' : 'failed'
    let message = tool.observationFailure?.message ?? (tool.result?.kind === 'error' ? tool.result.message
      : serviceToolOutcome(tool.call.name, tool.result)?.message ?? '工具操作尚未确认完成')
    if ((tool as SettledExecutionTool).retiredReadAttempt) {
      status = 'unverified'
      message = '旧运行的纯读等待已退役；原验收目的尚未由等价当前观察证明。保存和导出以各自回执为准。'
    }
    if (pending) {
      const { job, latest } = pending
      if (status !== 'unknown') {
        status = 'pending'
        if (latest) {
          receipt = latest.receipt
          if (unknownJobStatus(latest.data)) {
            status = 'unknown'; message = '原作业结果未知；请查询原作业，不要重新提交'
          } else if (latest.data.terminal === true && latest.data.status === 'ready') {
            const application = job.kind === 'image' && serviceToolOutcome(receipt.call.name, receipt.result)
            if (application && (application.status === 'failed' || application.status === 'unknown')) {
              status = application.status; message = application.message
            } else {
              status = 'unverified'; message = '原作业已完成，成果可读取；尚未回读所需结果'
            }
          }
        }
      }
    }
    issues.push({ callId: tool.callId, name: tool.call.name, status, message,
      requestId: receipt.requestId, receiptCallId: receipt.callId,
      ...(pending ? { job: pending.job.id, kind: pending.job.kind } : {}) })
  }
  if(record.tools.some(requestedOutput)&&!hasConfirmedOutput(record, jobs))
    issues.push({name:'交付',status:'unverified',message:'尚未取得正式内容应用、文件创建、保存或写出的成果回执；中间诊断已保留'})
  for (const fact of newFileDeliveryFacts(record).filter(unconfirmedSave)) {
    const receipt = record.tools.slice().reverse().find(tool => {
      const data = tool.result?.kind === 'read' ? tool.result.data as { documentResult?: Record<string, unknown> } | null : null
      const mutation = operationFact(tool.call.name, tool.result) ?? (fileMutations.has(tool.call.name) ? data?.documentResult : null)
      return mutation?.status === 'applied' && typeof mutation.documentId === 'string'
        && deliveryDocumentId(record, mutation.documentId) === fact.documentId && mutation.revision === fact.revision
    })
    issues.push({ name: 'project.save', status: 'unsaved', documentId: fact.documentId,
      ...(receipt ? { callId: receipt.callId, receiptCallId: receipt.callId, requestId: receipt.requestId } : {}),
      message: `${fact.label} 的文档版本 ${fact.revision} 尚未确认保存到目标文件` })
  }
  issues.push(...deliveryCompletionIssues(record))
  issues.push(...runtimeObservationIssues(record, false))
  issues.push(...requiredInteractionIssues(record))
  const requiresCreationEvidence = (value: unknown) => {
    if (!jobArtifactRecord(value)) return false
    const requirements = jobArtifactRecord(value.requirements) ? value.requirements : undefined
    const review = jobArtifactRecord(value.review) ? value.review : undefined
    return Array.isArray(requirements?.checks) && requirements.checks.length > 0
      || Array.isArray(requirements?.conditions) && requirements.conditions.length > 0
      || !!review && (!Array.isArray(review.checks) || review.checks.length > 0)
  }
  const necessaryCreation = record.workflow?.definition.nodes.some(node => node.kind === 'tool' && node.call.name === 'workflow.candidate'
    && requiresCreationEvidence(node.call.input))
    || record.tools.some(tool => tool.call.name === 'workflow' && !tool.notInvokedReason && tool.call.input
      && typeof tool.call.input === 'object' && 'preset' in tool.call.input && tool.call.input.preset === 'creation'
      && requiresCreationEvidence(tool.call.input))
  if (necessaryCreation) {
    const adopted = record.tools.filter(tool => tool.state === 'returned' && tool.origin === 'host' && tool.call.name === 'workflow.review-gate'
      && tool.call.input && typeof tool.call.input === 'object' && 'mode' in tool.call.input && tool.call.input.mode === 'delivery').at(-1)
    const delivery = adopted?.result?.kind === 'read' ? adopted.result.data as { status?: string; quality?: string } : undefined
    if (delivery?.status !== 'ready-to-save' || !['necessary-conditions-passed', 'declared-checks-passed'].includes(delivery.quality ?? ''))
      issues.push({ name: '交付质量', status: 'unverified', code: 'creation-quality-unverified',
        message: '任务必要内容、编辑性、布局或作者功能尚未由同版本候选通过交付消费；保存、工作图结束和人工解锁不改变该质量结论。' })
  }
  if (record.input.orchestration === 'workflow' && !record.delegatedBy) {
    const workflow = record.workflow
    const executed = workflow && Object.values(workflow.nodes).some(node => node.status === 'succeeded'
      && node.callId && record.tools.some(tool => tool.callId === node.callId && tool.state === 'returned'
        && !tool.notInvokedReason && tool.result && tool.result.kind !== 'error'))
    if (!workflow || !executed || workflow.status !== 'completed' && workflow.status !== 'exited') issues.push({ name: 'workflow', status: 'unverified',
      code: 'workflow-intent-unfulfilled', message: !workflow || !executed
        ? '本次 /workflow 意图尚未由原任务的实际工作图执行证明；文字说明与普通工具调用不代替 Workflow。'
        : '本次 /workflow 的原工作图尚未完成；保留节点、Job 与未完成事实，未另建任务或重放动作。' })
  }
  for (const file of missingHandoffFiles(record)) {
    issues.push({ name: 'workflow', status: 'unverified', code: 'workflow-file-pending',
      message: '已复用部分流程，尚无以下文件的交付回执：' + file })
  }
  for (const item of workflowPendingTargets(record, unresolved.length > 0)) {
    issues.push({ name: 'workflow', status: 'unverified',
      code: item.canContinue ? 'workflow-target-pending' : 'workflow-target-blocked',
      message: `${item.target} 尚未确认同版保存与验证（候选 ${item.nodeId}，图修订 ${item.revision}）。`
        + (item.canContinue ? '可由主助手用 revise 接手。' : '请先核实原操作和未完成项。') })
  }
  return issues
}

/** An interrupted turn can lack a final reply. Keep the actual files visible
 * without promoting a generated preview or a temporary assembly to delivery. */
function deliveryReceiptSummary(record: ExecutionRunRecord, alreadyReported?: string) {
  const retriesOnly = record.status === 'completed'
  const results = new Map<string, { file: string; refused: boolean }>()
  for (const tool of record.tools) {
    if (tool.state !== 'returned' || tool.notInvokedReason) continue
    const refused = rejectedExport(tool)?.destination ?? rejectedSaveAs(tool)?.destination
    if (refused) {
      const key = deliveryPath(record, refused)
      const prior = results.get(key)
      if (retriesOnly) results.set(key, { file: refused, refused: true })
      else if (prior) prior.refused = true
    } else if (!retriesOnly || results.size) {
      const exported = exportFact(tool.call.name, tool.result)
      const saved = persistedFilePath(tool)
      const files = exported && (currentExport(exported) || writtenCompanion(record, tool))
        ? exportPaths(exported) : saved ? [saved] : []
      for (const file of files) results.set(deliveryPath(record, file), { file, refused: false })
    }
  }
  if (alreadyReported) results.delete(deliveryPath(record, alreadyReported))
  // The event redactor treats adjacent, unspaced local paths as a single path.
  return [...results.values()].map(({ file, refused }) => {
    if (retriesOnly) return refused ? `“${file}”未写入（被拒）` : `已写入“${file}”`
    return `此前写入“${file}”` + (refused ? '，后续写入被拒' : '')
  }).join('； ')
}

/** Only receipt-backed facts are summarized; scratch cleanup is not a new task failure. */
export function runEndSummary(record: ExecutionRunRecord): string | undefined {
  const noteProblems = record.tools.filter(tool => tool.call.name === 'task.note').flatMap(tool => {
    if (tool.result?.kind === 'error') return [tool.result.message]
    const diagnostics = tool.result?.kind === 'read' && tool.result.data && typeof tool.result.data === 'object'
      ? (tool.result.data as { diagnostics?: unknown }).diagnostics : null
    return Array.isArray(diagnostics) ? diagnostics.filter((item): item is string => typeof item === 'string') : []
  })
  const noteWarning = noteProblems.length ? '工作笔记诊断：' + [...new Set(noteProblems)].join('；') : undefined
  const diagnosticFailures = record.tools.filter((tool, index) => optionalObservationFailure(tool)
    && !record.tools.slice(index + 1).some(later => sameObservedTarget(tool, later)))
  const diagnosticWarning = diagnosticFailures.length ? '可选画面诊断未完成，相关视觉结果未验证：'
    + [...new Set(diagnosticFailures.map(tool => tool.observationFailure?.message
      ?? (tool.result?.kind === 'error' ? tool.result.message : '画面不可用')))].join('；') : undefined
  const auditWarnings=executionAuditWarnings(record)
  const auditWarning=auditWarnings.length?'中间操作警告 '+auditWarnings.length+' 项，完整失败与诊断已保留在运行记录':undefined
  if (record.status === 'completed') return [record.failure?.message, diagnosticWarning, noteWarning,
    auditWarning && deliveryReceiptSummary(record), auditWarning].filter(Boolean).join('；') || undefined
  const parts: string[] = []
  let reportedPath: string | undefined
  if (record.remainingGoal?.length) parts.push('剩余工作：' + record.remainingGoal.join('；'))
  if (record.status === 'stopped') parts.push('任务已停止')
  else if (record.failure?.message) parts.push(record.failure.message.replace(/。$/, ''))
  else if (record.status === 'partial') {
    const issue = executionCompletionIssues(record).at(-1)
    if (issue && !record.remainingGoal?.includes(issue.message)) parts.push(issue.message.replace(/。$/, ''))
    reportedPath = issue?.savedPath
  }
  const written = deliveryReceiptSummary(record, reportedPath)
  if (written) parts.push(written)
  const directApplied = record.tools.filter(tool => tool.call.name !== 'build.import'
    && committedFact(tool.call.name, tool.result)?.status === 'applied').length
  const importApplied = record.tools.filter(tool => tool.call.name === 'build.import'
    && tool.result?.kind === 'document-operation' && tool.result.result.status === 'applied').length
  if (directApplied) parts.push(`已保留 ${directApplied} 项正式文档修改`)
  if (diagnosticWarning) parts.push(diagnosticWarning)
  if (noteWarning) parts.push(noteWarning)
  if (importApplied) parts.push(`已正式导入 ${importApplied} 项构建成果`)
  const createdFiles = record.tools.filter(tool => fileCreated(tool.call.name, tool.result)).length
  if (createdFiles) parts.push(`已创建 ${createdFiles} 个文件`)
  const fileFacts = newFileDeliveryFacts(record)
  const unsaved = fileFacts.filter(unconfirmedSave)
  if (unsaved.length) parts.push(`新文件的修改尚未确认保存：${unsaved.map(fact => `${fact.label}（文档版本 ${fact.revision}）`).join('、')}；可恢复状态不等于目标文件已写盘`)
  const importedDocuments = new Set(record.tools.filter(tool => tool.call.name === 'office.importPptx'
    && fileCreated(tool.call.name, tool.result)).flatMap(tool => {
      const data = tool.result?.kind === 'read' ? tool.result.data as { documentId?: unknown } : undefined
      return typeof data?.documentId === 'string' ? [deliveryDocumentId(record, data.documentId)] : []
    }))
  const scaffolds = fileFacts.filter(fact => fact.revision === null && isNativeProjectFilename(fact.label) && !importedDocuments.has(fact.documentId))
  if (scaffolds.length) parts.push(`仅有创建回执、未见课件内容提交：${scaffolds.map(fact => fact.label).join('、')}`)
  const savedArtifacts = record.tools.filter(tool => artifactSave(tool)
    && serviceToolOutcome(tool.call.name, tool.result)?.status === 'written').length
  if (savedArtifacts) parts.push(`已保存 ${savedArtifacts} 项作业成果`)
  const savedOffice = new Set(record.tools.filter(tool => tool.call.name.startsWith('office.') && tool.call.name !== 'office.importPptx'
    && serviceToolOutcome(tool.call.name, tool.result)?.status === 'saved').flatMap(tool => {
      const data = tool.result?.kind === 'read' ? tool.result.data as { path?: unknown } : undefined
      return typeof data?.path === 'string' ? [data.path] : []
    })).size
  if (savedOffice) parts.push(`已保存 ${savedOffice} 个 Office 文件`)
  const officeDraftEdits = record.tools.filter(tool => tool.call.name.startsWith('office.') && serviceToolOutcome(tool.call.name, tool.result)?.status === 'draft-applied').length
  if (officeDraftEdits) parts.push(`已应用 ${officeDraftEdits} 项 Office 草稿修改，写盘以保存回执为准`)
  const attemptedJobs = new Set(record.tools.filter(tool => tool.call.name.startsWith('build.')).map(jobOf).filter((job): job is string => !!job))
  const imported = importedJobs(record)
  if ([...attemptedJobs].some(job => !imported.has(job))) parts.push('另有暂存构建未导入；正式文档是否保存以保存回执为准')
  const unresolved = record.status === 'partial' ? unresolvedToolFailures(record) : []
  const ambiguousReadAfterEdit = !record.failure && (directApplied > 0 || importApplied > 0)
    && unresolved.length > 0 && unresolved.every(tool => (tool.call.name === 'read' || tool.call.name === 'inspect')
      && tool.result?.kind === 'error' && (tool.result.code === 'invalid-target' || tool.result.code === 'target-conflict'))
  if (record.status === 'partial' && ambiguousReadAfterEdit) parts.push('读取尝试失败，修改已应用；是否遗漏参考内容仍需确认')
  else if (record.status === 'stopped' || record.status === 'partial') parts.push('剩余工作未完成')
  return parts.length ? `${parts.join('；')}。` : undefined
}
