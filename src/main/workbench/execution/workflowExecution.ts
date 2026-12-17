import { z } from 'zod'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { WorkflowNode, WorkflowNodeState, WorkflowState } from '../../../shared/workbench/workflow'
import type { ToolResult } from '../../../shared/workbench/tools'
import type { ContentApplyDiagnostic } from '../../../core/contentApply/planning/types'
import { contentApplyFact } from '../../../core/tools/modelToolResult'
import { modelJsonFits } from '../../../core/tools/modelDeliveryBudget'
import type { ViewCheckInput, ViewCheckReceipt } from '../../../core/tools/ViewActionTools'
import { savedSelection, serviceToolOutcome, toolFailed } from './executionOutcome'
import { toolRegistration } from '../../../core/tools/ToolCatalog'
import { workflowTextProduct } from '../../../core/tools/WorkflowIntent'
import { contextMessageId, projectModelDeliveryValue } from './ExecutionContextProjection'
import { resolveWorkflowInput, workflowNodeComplete } from './workflowGraph'

export function workflowOutputSource(node: WorkflowNodeState): string | undefined {
  if (!node.runId) return undefined
  if (node.resultCallId ?? node.callId) return `run:${node.resultRunId ?? node.runId}:tool:${encodeURIComponent((node.resultCallId ?? node.callId)!)}`
  if (node.messageIndex !== undefined) return contextMessageId(node.runId, node.messageIndex)
  return undefined
}

function workflowToolReceipt(node: WorkflowNodeState, sources: ReadonlyMap<string, ExecutionRunRecord>) {
  const runId = node.resultRunId ?? node.runId, callId = node.resultCallId ?? node.callId
  const tool = runId && callId ? sources.get(runId)?.tools.find(value => value.callId === callId) : undefined
  return tool?.state === 'returned' ? tool.result : undefined
}

/** Read the original owner record. A graph stores references, never copied tool bodies. */
export function workflowOutputValue(state: WorkflowState, id: string, sources: ReadonlyMap<string, ExecutionRunRecord>): unknown {
  const node = state.nodes[id]
  if (!node || node.status !== 'succeeded') return undefined
  if (Object.hasOwn(node, 'output')) return node.output
  const sourceId = node.resultRunId ?? node.runId
  const source = sourceId ? sources.get(sourceId) : undefined
  if (node.resultCallId ?? node.callId) {
    return workflowToolReceipt(node, sources)
  }
  return node.messageIndex !== undefined ? source?.messages[node.messageIndex]?.content : undefined
}

function programAdoptionSummary(receipt?: ToolResult) {
  if (receipt?.kind === 'error') return { kind: 'error', code: receipt.code, message: receipt.message }
  const apply = contentApplyFact('project.apply', receipt)
  if (!apply || receipt?.kind !== 'read') return undefined
  const { path, rootCount, containerCount, replacedFactoryEmptyRoot } = receipt.data as {
    path: string; rootCount?: number; containerCount?: number; replacedFactoryEmptyRoot?: boolean }
  return { path, rootCount, containerCount, replacedFactoryEmptyRoot, commit: apply.commit, usability: apply.usability,
    diagnostics: apply.diagnostics.filter(issue => issue.level !== 'info').map(({ lineText: _source, ...issue }) => issue) }
}

function slideAdoptionSummary(receipt: ToolResult | undefined, includeCheckInputs: boolean, budget: number) {
  if (receipt?.kind === 'error') return { kind: 'error', code: receipt.code, message: receipt.message,
    ...(receipt.data && typeof receipt.data === 'object' && 'commit' in receipt.data ? { commit: receipt.data.commit } : {}) }
  const apply = contentApplyFact('project.apply', receipt)
  if (!apply || receipt?.kind !== 'read') return undefined
  type PageIssue = ContentApplyDiagnostic & { path?: string; surfaceId?: string }
  type Check = { available: boolean; input?: ViewCheckInput }
  const { targets, pageDiagnostics, playbackChecks } = receipt.data as { targets?: unknown[]; pageDiagnostics?: PageIssue[];
    playbackChecks?: { reveal: Check & { mode?: 'entry' | 'reveal' }; choice: Check } }
  const located = (pageDiagnostics ?? []).filter(issue => issue.level !== 'info')
  const key = (issue: PageIssue) => JSON.stringify([issue.level, issue.code, issue.message, issue.sourcePath, issue.file, issue.line, issue.column, issue.reference])
  const locatedKeys = new Set(located.map(key))
  const issues: PageIssue[] = [...located, ...apply.diagnostics.filter(issue => issue.level !== 'info' && !locatedKeys.has(key(issue)))]
  // Keep error locations ahead of warnings when the ordinary model delivery budget truncates the list.
  const errors = issues.filter(issue => issue.level === 'error')
  const summary = { commit: apply.commit, usability: apply.usability, ...(targets ? { pageCount: targets.length } : {}),
    diagnosticCount: issues.length, errorCount: errors.length,
    ...(issues.length ? { pageDiagnostics: [...errors, ...issues.filter(issue => issue.level !== 'error')]
      .map(({ lineText: _source, ...location }) => location) } : {}) }
  if (!playbackChecks) return summary
  // Each executable input stays whole. When the graph already owns the checks, its result nodes carry the actual observations.
  if (includeCheckInputs && modelJsonFits({ ...summary, playbackChecks }, budget)) return { ...summary, playbackChecks }
  const { available, mode } = playbackChecks.reveal
  return { playbackChecks: { reveal: { available, ...(mode ? { mode } : {}) }, choice: { available: playbackChecks.choice.available } }, ...summary }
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
  if (tool.call.name === 'job.wait' && outcome?.status === 'pending') return
  const data = tool.result?.kind === 'read' && tool.result.data && typeof tool.result.data === 'object'
    ? tool.result.data as { job?: unknown; kind?: unknown; snapshot?: unknown; failure?: unknown;
      check?: { status?: string } } : undefined
  const acceptedJob = outcome?.status === 'pending' && typeof data?.job === 'string' && !!data.job
    && (toolRegistration(tool.call.name)?.effect === 'delegation-job'
      || ['compute.run', 'image.generate', 'image.edit', 'workflow.interaction-review'].includes(tool.call.name))
  const requiredPlayback = tool.call.name === 'view.check' && (tool.call.input as { purpose?: string } | undefined)?.purpose === 'required'
  const playbackIncomplete = requiredPlayback && data?.check?.status !== 'passed'
  const failed = !tool.result || tool.observationFailure || playbackIncomplete
    || toolFailed(tool.call.name, tool.result) && !acceptedJob && !savedSelection(tool)
  node.status = failed ? 'failed' : 'succeeded'
  node.finishedAt = now
  if (failed) node.error = tool.result?.kind === 'error' ? tool.result.message
    : tool.observationFailure?.message ?? outcome?.message ?? (playbackIncomplete
      ? data?.check?.status === 'failed' ? '必要播放检查发现实际缺陷，请核对该步骤原回执。'
        : '必要播放检查证据不足。请核对起点、控件和预期结果后补查；仅凭此回执不能判断作品缺陷。'
      : '节点未取得成功回执；已发生的操作保留，未自动重放。')
  if (failed) {
    const owner = ['job.wait', 'job.status', 'job.cancel'].includes(tool.call.name) && data?.kind === 'delegation'
      ? data.snapshot : toolRegistration(tool.call.name)?.effect === 'delegation-job' || tool.call.name === 'workflow.interaction-review' ? data : undefined
    const fact = owner && typeof owner === 'object' && 'failure' in owner ? owner.failure : undefined
    const failure = fact && typeof fact === 'object' && 'phase' in fact && 'code' in fact
      && (fact.phase === 'preparation' || fact.phase === 'execution') && typeof fact.code === 'string' && fact.code
      ? { phase: fact.phase, code: fact.code } : undefined
    if (outcome?.status === 'unknown' || tool.observationFailure?.outcome === 'unknown') node.failureKind = 'unknown'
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
  if (!state) return false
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

function isolatedDependencyOutput(state: WorkflowState, id: string, sources: ReadonlyMap<string, ExecutionRunRecord>, explicit = false): unknown {
  const value = workflowOutputValue(state, id, sources)
  const node = state.definition.nodes.find(candidate => candidate.id === id)
  if (node?.kind !== 'tool' || value === undefined) return value
  if (node.call.name === 'web.search') {
    const parsed = searchEvidence.safeParse(value)
    if (!parsed.success) throw new Error('上游网页检索回执缺少可核实的来源，未向下游传递原始服务数据。')
    return parsed.data
  }
  // task.note includes the ambient parent goal. Keep it only for an explicit selector.
  if (explicit || node.call.name !== 'task.note' || !value || typeof value !== 'object'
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
  const dependencies = Object.fromEntries((definition.needs ?? []).map(id => [id, {
    status: state.nodes[id].status, sourceId: workflowOutputSource(state.nodes[id]),
    output: isolatedDependencyOutput(state, id, sources),
  }]))
  return { name: state.definition.name, revision: state.revision,
    current: { id: definition.id, kind: 'worker' as const, task: definition.task, ...(textProduct ? { textProduct } : {}),
      inputs: { dependencies, ...(definition.inputs === undefined ? {} : {
        provided: resolveWorkflowInput(definition.inputs, id => isolatedDependencyOutput(state, id, sources, true)),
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
    ...(state.replacements ? { replacements: { ...state.replacements } } : {}),
    current: current?.kind === 'agent' ? { id: current.id, task: current.task, inputs } : null,
    nodes: state.definition.nodes.map(node => ({ id: node.id, ...(node.label ? { task: node.label } : {}), kind: node.kind, status: state.nodes[node.id].status,
      ...(state.replacements?.[node.id] ? { replacedBy: state.replacements[node.id] } : {}),
      ...(state.nodes[node.id].failureKind ? { failureKind: state.nodes[node.id].failureKind } : {}),
      ...(state.nodes[node.id].error ? { error: state.nodes[node.id].error } : {}),
      ...(state.nodes[node.id].reason ? { reason: state.nodes[node.id].reason } : {}),
      ...(state.nodes[node.id].jobId ? { job: state.nodes[node.id].jobId } : {}) })),
    ...(state.definition.schemaVersion === 2 ? { results: Object.fromEntries(state.definition.nodes.flatMap(node => {
      const status = state.nodes[node.id], sourceId = workflowOutputSource(status)
      const slides = node.kind === 'tool' && node.id.endsWith(':slides') && node.call.name === 'project.apply'
        && node.call.input && typeof node.call.input === 'object' && ('pagesFrom' in node.call.input || 'pages' in node.call.input)
      const program = node.kind === 'tool' && node.id.endsWith(':program') && node.call.name === 'project.apply'
        && node.call.input && typeof node.call.input === 'object' && 'intent' in node.call.input && node.call.input.intent === 'program.set'
      const playback = node.kind === 'tool' && node.call.name === 'view.check' && /:check-(?:reveal|choice)$/.test(node.id)
      const save = node.kind === 'tool' && node.call.name === 'file.save' && (node.id === 'existing:save' || /:save-(?:slides|program)$/.test(node.id))
      if (status.status !== 'succeeded' && !((slides || program || playback || save) && status.status === 'failed')) return []
      if (!slides && !program && !playback && !save && node.kind !== 'worker' && state.definition.nodes.some(other => other.needs?.includes(node.id))) return []
      const budget = Math.max(1024, Math.floor(12000 / state.definition.nodes.length))
      const value = slides ? slideAdoptionSummary(workflowToolReceipt(status, sources),
        !state.nodes[node.id.replace(/:slides$/, ':check-reveal')], projectOutput ? budget : Infinity)
        : program ? programAdoptionSummary(workflowToolReceipt(status, sources))
        : playback ? slidePlaybackSummary(workflowToolReceipt(status, sources))
          : save ? workflowToolReceipt(status, sources) : workflowOutputValue(state, node.id, sources)
      return [[node.id, { sourceId, output: projectOutput && sourceId
        ? projectModelDeliveryValue(value, sourceId, budget) : value }]]
    })) } : {}) }
}
