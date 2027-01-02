import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { SavedCourseIdentity } from '../../../shared/workbench/documentSave'
import type { WorkflowNode, WorkflowNodeState, WorkflowState } from '../../../shared/workbench/workflow'
import type { ToolResult } from '../../../shared/workbench/tools'
import { jobViewReceipt, saveFact } from '../../../core/tools/modelToolResult'
import type { ViewCheckReceipt } from '../../../core/tools/ViewActionTools'
import { delegationJobProducer, savedSelection, serviceToolOutcome, toolFailed, type SettledExecutionRun } from './executionOutcome'
import { candidateDocumentBinding, workflowPendingTargets } from './workflowPendingTargets'
import { glxWorkflowCreateSchema, workflowTextProduct } from '../../../core/tools/WorkflowIntent'
import { projectEditInputSchema } from '../../../core/v2/projectEdit'
import type { ProjectData } from '../../../core/v2/guolingProject'
import { documentOperationDigest } from '../../../core/documents/documentDigest'
import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import { prepareExistingGlxSlides, prepareGlxWorkflowCreation, resolveGlxWorkflowSources } from './creationWorkflow'
import { projectModelDeliveryValue } from './ExecutionContextProjection'
import { resolveWorkflowInput, workflowNodeComplete } from './workflowGraph'
import { replyCodeBlocks } from '../../../shared/html/htmlReplyCandidates'
import { isolatedMaterials } from './materialHandoff'
import { tableAuthorInput } from './tableWorkflow'

type WorkflowCall = ExecutionToolRecord['call']
type WorkflowSources = ReadonlyMap<string, ExecutionRunRecord>

/** A graph contains the manuscript. Admission and the file journal see the
 * ordinary, named create request and therefore the exact path being written. */
export function glxWorkflowWriteInput(call: WorkflowCall) {
  const input = call.input as { kind?: string; manuscript?: unknown } | null
  if (call.name !== 'file.write' || input?.kind !== 'glx-v2' || !Object.hasOwn(input, 'manuscript')) return
  const { destination } = glxWorkflowCreateSchema.parse(input)
  const parts = destination.replace(/\\/g, '/').split('/'), name = parts.pop()!
  return { mode: 'create', kind: 'glx-v2', name, path: parts.join('/') || '.', content: '',
    ...(parts.length ? { prepareParent: true } : {}) }
}

/** Resolve authorized source bytes only for the admitted host call. The
 * graph keeps the recipe and references, never a serialized document or key. */
export async function glxWorkflowDraft(record: ExecutionRunRecord, tool: ExecutionToolRecord, sources: WorkflowSources,
  gateway: DocumentToolGateway) {
  const state = record.workflow!
  const node = state.definition.nodes.find(n => state.nodes[n.id]?.callId === tool.callId)
  if (node?.kind !== 'tool' || node.call.name !== 'file.write' || tool.origin !== 'host'
    || (node.call.input as { kind?: string } | null)?.kind !== 'glx-v2') return
  const input = resolveWorkflowInput(node.call.input, id => workflowOutputValue(state, id, sources))
  const approved = glxWorkflowWriteInput({ name: 'file.write', input })
  if (!approved) return
  if (!isDeepStrictEqual(approved, tool.call.input)) throw new Error('工作流工程路径与已授权的新建请求不符')
  return prepareGlxWorkflowCreation(input, resolveGlxWorkflowSources(gateway, record.runId))
}

const glxOwner = z.object({
  kind: z.literal('glx-v2'), documentId: z.string().min(1), epoch: z.string().min(1),
  revision: z.int().nonnegative(), target: z.string().min(1), operationId: z.string().min(1),
  operations: projectEditInputSchema.shape.operations,
})

const existingSlides = z.strictObject({
  project: z.string().min(1), firstPage: z.string().min(1), pagesFrom: z.string().min(1), assetBase: z.string().optional(),
})

export function glxWorkflowStage(nodeId: string) {
  const stage = /^(task:[^:]+):(?:(save|export)-)?(program|slides)$/.exec(nodeId)
  if (!stage) return
  const [, task, action, kind] = stage
  return { task, action, kind, creation: task + ':create-' + kind }
}

/** Only the plan's own in-place save takes over initial delivery of a new project. */
export function plannedWorkflowCreates(state?: WorkflowState): string[] {
  if (!state) return []
  const calls: string[] = []
  for (const node of state.definition.nodes) {
    if (node.kind !== 'tool' || node.call.name !== 'file.save' || node.when) continue
    const stage = glxWorkflowStage(node.id)
    if (stage?.action !== 'save') continue
    const callId = state.nodes[stage.creation]?.callId
    if (callId && isDeepStrictEqual(node.call.input, { target: { $ref: { node: stage.creation, path: ['data', 'target'] } } }))
      calls.push(callId)
  }
  return calls
}

/** Bind the original host's receipt to the existing execution engine. The
 * engine alone owns journal admission, dispatch, suspension and reconciliation. */
export async function bindGlxWorkflowNode(record: ExecutionRunRecord, nodeId: string, call: WorkflowCall,
  sources: WorkflowSources, gateway: DocumentToolGateway,
  reopen?: (binding: SavedCourseIdentity, documentId: string) => Promise<string>): Promise<{
    call: WorkflowCall; expectedDocument?: ExecutionToolRecord['hostExpectedDocument']; files?: ProjectData['files']
  } | undefined> {
  const binding = candidateDocumentBinding(record, nodeId, call, id => workflowToolRecord(record.workflow!.nodes[id], sources))
  if (binding) {
    const { expectedDocument, renew } = binding
    if (renew) {
      const target = await gateway.issueTarget(record.runId, expectedDocument.documentId, { kind: 'document' })
      call = { ...call, input: { ...call.input as object, [renew]: target } }
    }
    return { call, expectedDocument }
  }
  if (nodeId === 'delivery:connect' && call.name === 'project.edit') {
    const gate = record.workflow?.nodes['delivery:gate']
    const receipt = gate?.status === 'succeeded' && workflowToolRecord(gate, sources)
    if (!receipt || receipt.origin !== 'host' || receipt.call.name !== 'workflow.review-gate' || receipt.result?.kind !== 'read')
      throw new Error('GLX 接线缺少原交付回执')
    const { currentDocument: expected, linkOperations } = receipt.result.data as {
      currentDocument: NonNullable<ExecutionToolRecord['hostExpectedDocument']>
      linkOperations: import('../../../core/tools/creationSceneLinks').CreationLinkOperation[] }
    if (!linkOperations?.length || !isDeepStrictEqual(call.input, { operations: linkOperations, expected }))
      throw new Error('GLX 接线方案与原交付核对不符')
    const files = await gateway.bindCreationLinkOperations(record.runId, expected, linkOperations)
    const operationId = 'link:' + documentOperationDigest([record.runId, expected, linkOperations, files])
    const operations = [...new Set(linkOperations.map(op => op.pageId))].map(pageId => ({ op: 'page.update', pageId, patch: {} }))
    return { call: { name: 'project.edit', input: { operationId, expectedRevision: expected.revision, operations } },
      files, expectedDocument: expected }
  }
  const write = glxWorkflowWriteInput(call)
  if (write) return { call: { name: call.name, input: write } }
  const stage = glxWorkflowStage(nodeId)
  if (!stage) return
  const state = record.workflow!, { task, action, kind, creation } = stage
  const producer = state.definition.nodes.find(n => n.id === creation)
  if (!producer && kind === 'slides') {
    const assembly = state.definition.nodes.find(n => n.id === task + ':slides')
    if (assembly?.kind !== 'tool' || assembly.call.name !== 'project.edit' || !assembly.call.input
      || typeof assembly.call.input !== 'object' || !Object.hasOwn(assembly.call.input, 'pagesFrom')) return
    if (!action) {
      const { project, firstPage, ...manuscript } = existingSlides.parse(call.input)
      const snapshot = await gateway.workflowSlideDocument(record.runId, project)
      const { documentId, epoch, revision } = snapshot
      const { files, operations } = await prepareExistingGlxSlides(snapshot, firstPage, manuscript,
        resolveGlxWorkflowSources(gateway, record.runId))
      const operationId = 'assemble:' + documentOperationDigest([record.runId, nodeId, documentId, epoch, revision, operations, files])
      return { call: { name: 'project.edit', input: { operationId, expectedRevision: revision, operations } },
        files, expectedDocument: { documentId, epoch, revision } }
    }
    const node = state.nodes[assembly.id]
    const tool = node.status === 'succeeded' ? workflowToolRecord(node, sources) : undefined
    if (action !== 'save' || tool?.origin !== 'host' || tool.call.name !== 'project.edit' || tool.result?.kind !== 'read'
      || !tool.hostExpectedDocument || call.name !== 'file.save'
      || (call.input as { target?: string } | null)?.target !== (assembly.call.input as { project?: string }).project)
      throw new Error('讲演保存缺少原始装配回执。')
    const { documentId, epoch, revision } = tool.hostExpectedDocument
    const edit = editReceipt.safeExtend({ documentId: z.string(), epoch: z.string() }).parse(tool.result.data)
    if (edit.documentId !== documentId || edit.epoch !== epoch || edit.beforeRevision !== revision)
      throw new Error('讲演装配回执与原工程不符。')
    const target = await gateway.issueTarget(record.runId, documentId, { kind: 'document' })
    return { call: { name: 'file.save', input: { target } }, expectedDocument: { documentId, epoch, revision: edit.revision } }
  }
  if (producer?.kind !== 'tool' || producer.call.name !== 'file.write'
    || (producer.call.input as { kind?: string } | null)?.kind !== 'glx-v2') return
  const receipt = (id: string, name: string) => {
    const node = state.nodes[id]
    const tool = node?.status === 'succeeded' ? workflowToolRecord(node, sources) : undefined
    if (tool?.origin !== 'host' || tool.state !== 'returned' || tool.call.name !== name
      || tool.result?.kind !== 'read' || tool.observationFailure || toolFailed(name, tool.result))
      throw new Error('GLX 工作流缺少原宿主节点回执')
    return { tool, result: tool.result, runId: node.resultRunId ?? node.runId! }
  }
  const original = receipt(creation, 'file.write')
  const created = glxOwner.parse(original.result.data)
  const { operationId } = created
  let { documentId, epoch, revision } = created
  let predecessor = original
  let fileVersion = original.tool.hostCreatedCourse?.fileVersion
  if (!action) {
    const request = projectEditInputSchema.parse(call.input)
    if (call.name !== 'project.edit' || request.operationId !== operationId || request.expectedRevision !== revision
      || request.fileMutations || !isDeepStrictEqual(request.operations, created.operations))
      throw new Error('GLX 工作流操作与建稿回执不符')
  } else {
    predecessor = receipt(task + ':' + kind, 'project.edit')
    const edit = editReceipt.safeExtend({ documentId: z.string(), epoch: z.string() }).parse(predecessor.result.data)
    const expected = predecessor.tool.hostExpectedDocument
    if (edit.documentId !== expected?.documentId || edit.epoch !== expected.epoch || edit.operationId !== operationId
      || edit.beforeRevision !== revision || edit.beforeRevision !== expected.revision
      || call.name !== (action === 'save' ? 'file.save' : 'document.export')
      || (call.input as { target?: string } | null)?.target !== created.target)
      throw new Error('GLX 保存目标与改页回执不符')
    documentId = edit.documentId
    epoch = edit.epoch
    revision = edit.revision
    if (action === 'export') {
      predecessor = receipt(task + ':save-' + kind, 'file.save')
      const save = saveFact('file.save', predecessor.result)
      if (save?.documentId !== documentId || save.epoch !== epoch || save.savedRevision !== revision)
        throw new Error('GLX 导出版本与保存回执不符')
      fileVersion = save.fileVersion
    }
  }
  const continued = predecessor.runId !== record.runId
  let target = created.target
  if (continued) {
    const binding = sources.get(original.runId)?.documentBindings?.[created.documentId]
    if (!reopen || binding?.kind !== 'glx-v2' || !fileVersion || binding.projectId !== original.tool.hostCreatedCourse?.projectId)
      throw new Error('没有原工程的保存绑定，未改写其他工程。')
    target = await reopen({ ...binding, fileVersion }, documentId)
  } else if (original.runId !== record.runId) target = await gateway.issueTarget(record.runId, documentId, { kind: 'document' })
  const current = await gateway.currentDeliveryDocument(record.runId, target)
  // The unsaved assembly belongs only to its live epoch. A clean saved file
  // may be reopened in a new session after verifying its version and project.
  if (current.revision !== revision || (!continued || action === 'save')
    && (current.documentId !== documentId || current.epoch !== epoch))
    throw new Error('GLX 工作流目标已改变，未覆盖当前稿')
  return { call: action ? { ...call, input: { ...call.input as object, target } } : call, expectedDocument: current }
}

// Public project.edit returns ProjectEditReceipt directly in data, without the
// legacy content adoption envelope. Never project source files into a summary.
const editReceipt = z.object({
  operationId: z.string().min(1), beforeRevision: z.int().nonnegative(), revision: z.int().nonnegative(),
  overlaps: z.array(z.unknown()), outOfBounds: z.array(z.unknown()), pageCount: z.int().positive().optional(),
  status: z.enum(['applied', 'unchanged']).optional(),
}).refine(data => data.revision === data.beforeRevision + (data.status === 'unchanged' ? 0 : 1))

function projectEditSummary(receipt?: ToolResult) {
  if (receipt?.kind === 'error') return { kind: 'error', code: receipt.code, message: receipt.message }
  if (receipt?.kind !== 'read') return
  const parsed = editReceipt.safeParse(receipt.data)
  return parsed.success ? parsed.data : undefined
}

export function workflowOutputSource(node: WorkflowNodeState): string | undefined {
  if (!node.runId) return undefined
  if (node.resultCallId ?? node.callId) return `run:${node.resultRunId ?? node.runId}:tool:${encodeURIComponent((node.resultCallId ?? node.callId)!)}`
  return undefined
}

export function workflowToolRecord(node: WorkflowNodeState, sources: ReadonlyMap<string, ExecutionRunRecord>) {
  const runId = node.resultRunId ?? node.runId, callId = node.resultCallId ?? node.callId
  return runId && callId ? sources.get(runId)?.tools.find(value => value.callId === callId) : undefined
}

function workflowToolReceipt(node: WorkflowNodeState, sources: ReadonlyMap<string, ExecutionRunRecord>) {
  const tool = workflowToolRecord(node, sources)
  return tool?.state === 'returned' ? tool.result : undefined
}

/** Read the original owner record. A graph stores references, never copied tool bodies. */
export function workflowOutputValue(state: WorkflowState, id: string, sources: ReadonlyMap<string, ExecutionRunRecord>): unknown {
  const node = state.nodes[id]
  if (!node || node.status !== 'succeeded') return undefined
  if (Object.hasOwn(node, 'output')) return node.output
  return workflowToolReceipt(node, sources)
}

function slidePlaybackSummary(receipt?: ToolResult) {
  if (receipt?.kind === 'error') return { status: 'unverified', code: receipt.code, message: receipt.message }
  const check = receipt?.kind === 'read' ? (receipt.data as { check?: ViewCheckReceipt } | null)?.check : undefined
  if (!check) return undefined
  return { status: check.status, ...(check.initial?.kind === 'error' ? { code: check.initial.code, message: check.initial.message } : {}),
    steps: check.steps.map(({ index, target, expectation, result }) => ({ index, target, expectation,
      ...(result.kind === 'error' ? { code: result.code, message: result.message } : {}) })) }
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
  const data = tool.result?.kind === 'read' && tool.result.data && typeof tool.result.data === 'object'
    ? tool.result.data as { job?: unknown; kind?: unknown; snapshot?: unknown; failure?: unknown;
      check?: { status?: string } } : undefined
  if (outcome?.status === 'pending' && (tool.call.name === 'job.wait'
    || tool.call.name === 'file.read' && (tool.call.input as { waitMs?: unknown } | null)?.waitMs !== undefined)) return
  const acceptedJob = outcome?.status === 'pending' && typeof data?.job === 'string' && !!data.job
    && (delegationJobProducer(tool) || ['compute.run', 'image.generate', 'image.edit'].includes(tool.call.name))
  const requiredPlayback = tool.call.name === 'view.check' && (tool.call.input as { purpose?: string } | undefined)?.purpose === 'required'
  const playbackIncomplete = requiredPlayback && data?.check?.status !== 'passed'
  const edit = tool.call.name === 'project.edit' && tool.result?.kind !== 'error'
  const parsed = edit && editReceipt.safeParse(data)
  const requested = tool.call.input as { operationId?: unknown; expectedRevision?: unknown } | undefined
  const invalidEdit = parsed && (!parsed.success || typeof requested?.operationId === 'string' && requested.operationId !== parsed.data.operationId
    || typeof requested?.expectedRevision === 'number' && requested.expectedRevision > parsed.data.beforeRevision)
  const failed = !tool.result || tool.observationFailure || playbackIncomplete || invalidEdit
    || toolFailed(tool.call.name, tool.result) && !acceptedJob && !savedSelection(tool)
  node.status = failed ? 'failed' : 'succeeded'
  node.finishedAt = now
  if (failed) node.error = tool.result?.kind === 'error' ? tool.result.message
    : tool.observationFailure?.message ?? outcome?.message ?? (invalidEdit ? '工程修改回执不完整或与操作不符，未推进交付。' : playbackIncomplete
      ? data?.check?.status === 'failed' ? '必要播放检查发现实际缺陷，请核对该步骤原回执。'
        : '必要播放检查证据不足。请核对起点、控件和预期结果后补查；仅凭此回执不能判断作品缺陷。'
      : '节点未取得成功回执；已发生的操作保留，未自动重放。')
  if (failed) {
    const owner = jobViewReceipt(tool.call.name, data) && data?.kind === 'delegation'
      ? data.snapshot : delegationJobProducer(tool) ? data : undefined
    const fact = owner && typeof owner === 'object' && 'failure' in owner ? owner.failure : undefined
    const failure = fact && typeof fact === 'object' && 'phase' in fact && 'code' in fact
      && (fact.phase === 'preparation' || fact.phase === 'execution') && typeof fact.code === 'string' && fact.code
      ? { phase: fact.phase, code: fact.code } : undefined
    if (invalidEdit || outcome?.status === 'unknown' || tool.observationFailure?.outcome === 'unknown') node.failureKind = 'unknown'
    else if (failure) {
      // The Job preserves facts from the original owner. Never classify its human-readable reason.
      node.failureKind = ['copy-unknown', 'job-create-unknown', 'resume-execution-unknown'].includes(failure.code) ? 'unknown'
        : ['file-not-authorized', 'job-not-authorized', 'native-not-authorized', 'resume-not-authorized', 'EACCES', 'EPERM'].includes(failure.code)
          ? 'permission' : failure.phase === 'preparation' ? 'protocol' : 'business'
    } else {
      // Existing tool error codes and older receipts keep their original compatibility path.
      const code = tool.result?.kind === 'error' ? tool.result.code : ''
      node.failureKind = /unknown/.test(code) ? 'unknown'
        : /not-authorized|permission|denied|scope|grant|forbidden/.test(code) ? 'permission'
          : /invalid|protocol|schema|argument/.test(code) ? 'protocol' : 'business'
    }
  } else { delete node.failureKind; delete node.error; delete node.reason }
}

export function workflowUnfinished(state: WorkflowState): string[] {
  return state.definition.nodes.filter(node => !Object.hasOwn(state.replacements ?? {}, node.id)
    && !workflowNodeComplete(state, node.id)).map(node => node.id)
}

/** A new instruction must reach the planner before an old graph can dispatch effects. */
export function workflowNeedsReview(record: ExecutionRunRecord): boolean {
  const state = record.workflow
  if (!state || state.status === 'exited') return false
  const count = record.steering?.filter(value => !value.senderRunId).length ?? 0
  return !state.reviewedInput || state.reviewedInput.runId !== record.runId || state.reviewedInput.steeringCount !== count
}

// Only evidence belongs in a child brief or its frozen file. The parent owns
// connection identifiers, request accounting, diagnostics and run-bound cursors.
// Use an allowlist at both levels, including when a worker explicitly selects a result.
const citation = z.object({ title: z.string(), url: z.string() })
const searchEvidence = z.object({
  kind: z.literal('read'),
  data: z.object({
    status: z.literal('results'), query: z.string(), searchedAt: z.string(),
    results: z.array(citation.extend({ snippet: z.string(), publishedAt: z.string().optional() })),
    summary: z.string().optional(), citations: z.array(citation).optional(),
  }),
})

// The candidate owns the downstream file. Keep the original reply for explicit references.
function workerProjection(value: unknown) {
  if (!value || typeof value !== 'object' || !('data' in value) || !value.data || typeof value.data !== 'object') return value
  const { text, ...data } = value.data as { text?: string; candidates?: { text?: string }[] }
  if (!text || typeof text !== 'string' || !Array.isArray(data.candidates) || data.candidates.length !== 1) return value
  const body = data.candidates[0]?.text
  if (body !== text) {
    const block = replyCodeBlocks(text).next().value
    if (!block || typeof block === 'number' || !/^(?:html?)?$/i.test(block.language) || block.source !== body
      || text.slice(0, block.start).trim() || text.slice(block.end).trim()) return value
  }
  return { ...value, data }
}

export function isolatedDependencyOutput(state: WorkflowState, id: string, sources: ReadonlyMap<string, ExecutionRunRecord>, recipient?: string): unknown {
  const value = workflowOutputValue(state, id, sources)
  const node = state.definition.nodes.find(candidate => candidate.id === id)
  if (recipient && node?.kind === 'worker') return workerProjection(value)
  if (node?.kind !== 'tool' || value === undefined) return value
  if (recipient && node.call.name === 'office.create') return tableAuthorInput(recipient, node, value)
  if (node.call.name === 'web.search') {
    const parsed = searchEvidence.safeParse(value)
    if (!parsed.success) throw new Error('上游网页检索回执缺少可核实的来源，未向下游传递原始服务数据。')
    return parsed.data
  }
  // task.note includes the ambient parent goal. Keep it only for an explicit selector.
  if (!recipient || node.call.name !== 'task.note' || !value || typeof value !== 'object'
    || !('kind' in value) || value.kind !== 'read' || !('data' in value) || !value.data || typeof value.data !== 'object')
    return value
  const data = value.data
  if (!('workingNote' in data) || !data.workingNote || typeof data.workingNote !== 'object' || Array.isArray(data.workingNote))
    return value
  const { goal: _parentGoal, ...workingNote } = data.workingNote as Record<string, unknown>
  return { ...value, data: { ...data, workingNote } }
}

/** Freeze one admitted node, not whichever branch happens to be active later. */
export function isolatedWorkflowHandoff(record: ExecutionRunRecord, definition: Extract<WorkflowNode, { kind: 'worker' }>,
  sources: ReadonlyMap<string, ExecutionRunRecord>) {
  const state = record.workflow!
  const textProduct = workflowTextProduct(definition)
  const materialHandoff = isolatedMaterials(record, definition)
  const dependencies = Object.fromEntries((definition.inputNeeds ?? definition.needs ?? []).map(id => [id, {
    status: state.nodes[id].status, sourceId: workflowOutputSource(state.nodes[id]),
    output: isolatedDependencyOutput(state, id, sources, definition.id),
  }]))
  return { name: state.definition.name, revision: state.revision,
    current: { id: definition.id, kind: 'worker' as const, task: definition.task, ...(textProduct ? { textProduct } : {}),
      ...(definition.singlePass && materialHandoff?.allowed !== false ? { singlePass: true as const } : {}),
      inputs: { dependencies, ...(materialHandoff ? { materialHandoff } : {}), ...(definition.inputs === undefined ? {} : {
        provided: resolveWorkflowInput(definition.inputs, id => isolatedDependencyOutput(state, id, sources)),
      }) } },
    context: { mode: 'isolated' as const, ...(definition.shared ? { shared: definition.shared } : {}),
      capabilityProfile: definition.capabilityProfile ?? 'general', skills: definition.skills ?? [] } }
}

/** A compact, source-backed stage handoff; it cannot grant permission or prove quality. */
export function workflowContextData(record: ExecutionRunRecord, sources: ReadonlyMap<string, ExecutionRunRecord>, projectOutput = true,
  settlement?: SettledExecutionRun) {
  const state = record.workflow
  if (!state) return undefined
  const pendingTargets = workflowPendingTargets(settlement ?? record)
  return { name: state.definition.name, revision: state.revision, status: state.status, needsReview: workflowNeedsReview(record),
    ...(pendingTargets.length ? { pendingTargets } : {}),
    ...(pendingTargets.some(item => item.canContinue) ? {
      handoff: '用 workflow revise 和当前 revision 接手。plan 用 after 引用原任务，完整图的新步骤用 continuesFrom 和 needs 指向候选 nodeId，工具参数引用原结果。保留已交付分支。',
    } : {}),
    schemaVersion: state.definition.schemaVersion,
    ...(state.replacements ? { replacements: { ...state.replacements } } : {}),
    nodes: state.definition.nodes.map(node => ({ id: node.id, ...(node.label ? { task: node.label } : {}), kind: node.kind, status: state.nodes[node.id].status,
      ...(node.reviewFor ? { reviewFor: node.reviewFor } : {}),
      ...(node.continuesFrom ? { continuesFrom: node.continuesFrom } : {}),
      ...(state.replacements?.[node.id] ? { replacedBy: state.replacements[node.id] } : {}),
      ...(state.nodes[node.id].failureKind ? { failureKind: state.nodes[node.id].failureKind } : {}),
      ...(state.nodes[node.id].error ? { error: state.nodes[node.id].error } : {}),
      ...(state.nodes[node.id].reason ? { reason: state.nodes[node.id].reason } : {}),
      ...(state.nodes[node.id].jobId ? { job: state.nodes[node.id].jobId } : {}) })),
    results: Object.fromEntries(state.definition.nodes.flatMap(node => {
      const status = state.nodes[node.id], sourceId = workflowOutputSource(status)
      if (node.kind === 'tool' && node.call.name === 'file.write' && status.status === 'succeeded') {
        const receipt = workflowToolReceipt(status, sources)
        const data = receipt?.kind === 'read' ? receipt.data as { sourceDiagnostics?: string[]
          linkedWorkbook?: { path: string; sessionId: string; version: 'saved' } } : undefined
        if (data?.sourceDiagnostics?.length || data?.linkedWorkbook) {
          const output = { ...(data.sourceDiagnostics?.length && { sourceDiagnostics: data.sourceDiagnostics }),
            ...(data.linkedWorkbook && { linkedWorkbook: data.linkedWorkbook }) }
          return [[node.id, { sourceId, output: projectOutput && sourceId
            ? projectModelDeliveryValue(output, sourceId, Math.max(1024, Math.floor(12000 / state.definition.nodes.length))) : output }]]
        }
      }
      const edit = node.kind === 'tool' && node.call.name === 'project.edit'
      const playback = node.kind === 'tool' && node.call.name === 'view.check'
      const save = node.kind === 'tool' && node.call.name === 'file.save' && (node.id === 'existing:save' || /:save-(?:slides|program)$/.test(node.id))
      if (status.status !== 'succeeded' && !((edit || playback || save) && status.status === 'failed')) return []
      if (!edit && !playback && !save && node.kind !== 'worker' && state.definition.nodes.some(other => other.needs?.includes(node.id))) return []
      const budget = Math.max(1024, Math.floor(12000 / state.definition.nodes.length))
      const value = node.kind === 'worker' ? workerProjection(workflowOutputValue(state, node.id, sources))
        : edit ? projectEditSummary(workflowToolReceipt(status, sources))
        : playback ? slidePlaybackSummary(workflowToolReceipt(status, sources))
          : save ? workflowToolReceipt(status, sources) : workflowOutputValue(state, node.id, sources)
      return [[node.id, { sourceId, output: projectOutput && sourceId
        ? projectModelDeliveryValue(value, sourceId, budget) : value }]]
    })) }
}
