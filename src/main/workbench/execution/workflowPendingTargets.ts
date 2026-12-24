import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import path from 'node:path'
import type { WorkflowDefinition, WorkflowNode, WorkflowState } from '../../../shared/workbench/workflow'
import type { ExecutionToolRecord } from '../../../shared/workbench/execution'
import { sourceDocumentVersion } from '../../../shared/workbench/document'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { committedFact, currentSave, saveFact, toolFailed } from '../../../core/tools/modelToolResult'
import { plannedWorkflowProduct } from '../../../core/tools/WorkflowIntent'
import { ordinaryToolRoute } from '../../../core/tools/ordinaryTools'
import { resolveFileCreation } from './AgentFileService'
import { isIndependentReadTool } from './ReadOnlyToolScheduler'
import { redirectWorkflowDependencies, workflowReplacementTarget } from './workflowGraph'
import { framesOf, pageIdentity } from './effectivePageDraft'
import { unresolvedToolFailures, viewCheckReceipt, type SettledExecutionRun, type SettledExecutionTool } from './executionOutcome'

type Fields = Record<string, unknown>
const fields = (value: unknown): Fields => value && typeof value === 'object' ? value as Fields : {}
const data = (tool?: ExecutionToolRecord) => fields(tool?.result?.kind === 'read' && tool.result.data)
const text = (value: unknown) => typeof value === 'string' && value ? value : undefined
const owner = (record: SettledExecutionRun, tool: SettledExecutionTool) => tool.sourceRunId ?? record.runId
const fail = (message: string): never => { throw new Error('Workflow: ' + message) }

type ToolNode = Extract<WorkflowNode, { kind: 'tool' }>
const isSave = (node: WorkflowNode): node is ToolNode =>
  node.kind === 'tool' && (node.call.name === 'file.write' || node.call.name === 'file.save')
const isRepair = (node: ToolNode) => node.call.name === 'file.patch'
  || node.call.name === 'file.write' && fields(node.call.input).mode === 'replace'
const isRequiredView = (node: ToolNode) => node.call.name === 'view.check' && fields(node.call.input).purpose === 'required'

function selects(value: unknown, id: string, key: string) {
  const ref = fields(fields(value).$ref)
  return ref.node === id && Array.isArray(ref.path) && ref.path.length === 2 && ref.path[0] === 'data' && ref.path[1] === key
}

function consumes(node: WorkflowNode, from: string) {
  if (!node.needs?.includes(from)) return false
  if (node.kind !== 'tool') return node.kind === 'worker'
  const input = fields(node.call.input)
  if (isRepair(node)) return selects(input.expectedVersion, from, 'version')
  if (node.call.name === 'project.edit') return selects(input.expectedRevision, from, 'revision')
  if (node.call.name === 'file.save') return fields(fields(input.source).$artifact).node === from
  return node.call.name === 'file.write' && selects(input.content, from, 'text')
}

export function checkCandidateLinks(nodes: ReadonlyMap<string, WorkflowNode>, replacements?: WorkflowState['replacements']) {
  const roots = new Map<string, string>()
  for (const node of nodes.values()) if (node.reviewFor) {
    if (node.kind === 'tool' && !isIndependentReadTool(node.call.name)) fail('reviewFor requires a candidate, not a publication')
    if (node.continuesFrom) continue
    if ([...roots.values()].includes(node.reviewFor)) fail('duplicate reviewFor target')
    roots.set(workflowReplacementTarget({ replacements }, node.id), node.reviewFor)
  }
  // The graph has already checked that needs is acyclic.
  for (const node of nodes.values()) if (node.continuesFrom) {
    let current = node
    while (current.continuesFrom) {
      const from = current.continuesFrom, source = nodes.get(from)
      if (!source || !consumes(current, from)) return fail(`${current.id} must consume the continuesFrom candidate ${from}`)
      current = source
    }
    const target = roots.get(current.id)
    if (!target || node.reviewFor && node.reviewFor !== target) fail(`${node.id} has an unknown or different reviewFor target`)
  }
}

export interface CandidateRevisionEvidence {
  record: SettledExecutionRun
  controlCallId: string
}

function revisionControl({ record, controlCallId }: CandidateRevisionEvidence) {
  const control = record.tools.find(tool => owner(record, tool) === record.runId && tool.callId === controlCallId)
  if (!control || control.origin === 'host' || control.call.name !== 'workflow' || control.state !== 'executing') return
  const input = fields(control.call.input)
  if (input.action === 'revise' && input.revision === record.workflow?.revision) return control
}

function unsettledForRevision(record: SettledExecutionRun, control: SettledExecutionTool) {
  const index = record.tools.indexOf(control)
  return unresolvedToolFailures(record).some(tool => !(tool.state === 'pending' && !tool.result && !tool.origin
    && owner(record, tool) === record.runId && tool.requestId === control.requestId
    && record.tools.indexOf(tool) > index && isIndependentReadTool(tool.call.name)))
}

export function bindCandidatePlan(state: WorkflowState, next: WorkflowDefinition, evidence?: CandidateRevisionEvidence) {
  if (!evidence || !fields(revisionControl(evidence)?.call.input).plan) return next
  const targets = workflowPendingTargets(evidence.record, false)
  return { ...next, nodes: next.nodes.map(node => {
    if (node.kind !== 'worker' || state.nodes[node.id] && state.nodes[node.id].status !== 'pending') return node
    const sources = targets.filter(item => node.needs?.includes(item.nodeId))
    if (sources.length > 1) fail('ambiguous candidate dependency')
    return sources.length ? { ...node, continuesFrom: sources[0].nodeId } : node
  }) }
}

function matchesDocument(input: Fields, original: Fields, from?: string) {
  const matches = (value: unknown, key: string) => !!text(original[key]) &&
    (value === original[key] || !!from && selects(value, from, key))
  return (input.documentId === undefined || matches(input.documentId, 'documentId'))
    && (input.target === undefined || matches(input.target, 'target'))
    && (input.project === undefined || ['documentId', 'target', 'path'].some(key => matches(input.project, key)))
}

// Renew only the handle. Edit the read revision and save the committed revision.
export function candidateDocumentBinding(record: SettledExecutionRun, nodeId: string, call: ExecutionToolRecord['call'],
  lookup: (id: string) => ExecutionToolRecord | undefined) {
  const state = record.workflow
  if (!state || call.name !== 'project.edit' && call.name !== 'file.save') return
  const nodes = state.definition.nodes, node = nodes.find(item => item.id === nodeId)
  const saving = call.name === 'file.save'
  const edit = saving ? nodes.find(item => item.kind === 'tool' && item.call.name === 'project.edit'
    && item.continuesFrom && node?.needs?.includes(item.id)) : node
  if (!edit?.continuesFrom) return
  const from = workflowReplacementTarget(state, edit.continuesFrom)
  const source = lookup(from), original = data(source), input = fields(call.input)
  const prior = pageIdentity(original)
  if (source?.origin !== 'host' || source.state !== 'returned' || source.observationFailure || !prior
    || !matchesDocument(input, original) || !saving && input.expectedRevision !== prior.revision)
    return fail('candidate edit requires the original document and revision')
  let expectedDocument = prior
  if (saving) {
    const applied = lookup(edit.id), result = data(applied), current = pageIdentity(result)
    if (applied?.origin !== 'host' || applied.state !== 'returned' || applied.call.name !== 'project.edit'
      || !current || current.documentId !== prior.documentId || current.epoch !== prior.epoch
      || result.beforeRevision !== prior.revision || input.expected !== undefined || !input.target)
      return fail('candidate save requires the original edit receipt')
    expectedDocument = current
  }
  const key = saving ? 'target' : 'project'
  const renew = state.nodes[from].runId !== record.runId && input[key] && input[key] === original.target ? key : undefined
  return { expectedDocument, renew }
}

function pathKey(record: SettledExecutionRun | undefined, name: unknown) {
  const absolute = path.resolve(record?.input.workspaceRoot ?? '.', String(name))
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

function samePath(record: SettledExecutionRun | undefined, a: unknown, b: unknown) {
  return !!text(a) && !!text(b) && pathKey(record, a) === pathKey(record, b)
}

function writePath(input: Fields) {
  if (input.mode !== 'create') return text(input.path)
  if ([input.path, input.name, input.kind].some(value => value !== undefined && typeof value !== 'string')) return
  const target = resolveFileCreation(input)
  return target && path.join(target.directory ?? '.', target.filename)
}

function isPublication(nodes: WorkflowNode[], node: ToolNode, record?: SettledExecutionRun, args = fields(node.call.input)) {
  if (node.call.name === 'file.save' || node.continuesFrom || typeof fields(node.call.input).content !== 'string') return true
  return nodes.some(root => root.reviewFor && samePath(record, writePath(args), root.reviewFor))
}

// A new handoff starts its own branch. A check may be downstream of an ordinary worker.
function branch(nodes: WorkflowNode[], step: WorkflowNode) {
  const ids = new Set([step.id])
  for (const id of ids) for (const node of nodes)
    if (!node.continuesFrom && node.needs?.includes(id)) ids.add(node.id)
  return nodes.filter(node => ids.has(node.id))
}

function checksFor(graph: WorkflowState, tail: WorkflowNode[], publications: WorkflowNode[]) {
  const checks = tail.filter(item => item.kind === 'tool' && (item.id.endsWith(':check')
    || isRequiredView(item) || item.call.name === 'file.read' && publications.some(save => item.needs?.includes(save.id))))
  const active = new Set(checks.map(check => workflowReplacementTarget(graph, check.id)))
  return tail.filter((item): item is ToolNode => item.kind === 'tool' && active.has(item.id))
}

function validStep(record: SettledExecutionRun, definition: WorkflowDefinition, target: string, before: WorkflowNode,
  original: Fields, step: WorkflowNode) {
  if (step.kind === 'worker') return !step.product || samePath(record, step.product.file, target)
  if (step.kind !== 'tool') return false
  const args = fields(step.call.input)
  if (step.call.name === 'file.save') return samePath(record, plannedWorkflowProduct(definition, step)?.file, target)
  if (step.call.name === 'project.edit') return original.documentId === target && !!pageIdentity(original)
    && matchesDocument(args, original, before.id)
  if (ordinaryToolRoute(step.call.name, args) !== 'file') return false
  if (isRepair(step)) return !!text(original.version) && samePath(record, original.path, args.path)
  return samePath(record, writePath(args), target) && completeText(original)
}

function validPublication(record: SettledExecutionRun, definition: WorkflowDefinition, target: string,
  before: WorkflowNode, original: Fields, step: WorkflowNode, save: ToolNode) {
  const input = fields(save.call.input)
  if (step.kind === 'worker') return save.needs?.[0] === step.id && samePath(record, plannedWorkflowProduct(definition, save)?.file, target)
  if (step.kind !== 'tool') return false
  if (step.call.name === 'project.edit') return save.call.name === 'file.save' && input.target !== undefined
    && matchesDocument(input, original, before.id) && input.source === undefined && input.expected === undefined
    && (input.destination === undefined || samePath(record, input.destination, original.path))
  const source = definition.nodes.find(item => selects(input.content, item.id, 'text'))
  return isRepair(step) && save.call.name === 'file.write' && ordinaryToolRoute(save.call.name, input) === 'file'
    && samePath(record, writePath(input), target)
    && source?.kind === 'tool' && source.id !== before.id && source.call.name === 'file.read'
    && ordinaryToolRoute(source.call.name, source.call.input) === 'file'
    && !!source.needs?.includes(step.id) && samePath(record, fields(source.call.input).path, original.path)
}

// Only pending obligations can change. reviseWorkflow already freezes started nodes.
function retainBranch(state: WorkflowState, next: WorkflowDefinition, record?: SettledExecutionRun) {
  for (const step of state.definition.nodes) {
    if (!step.reviewFor && !step.continuesFrom) continue
    const active = workflowReplacementTarget(state, step.id)
    const anchor = next.nodes.find(node => node.id === active)
    if (step.continuesFrom && anchor?.continuesFrom !== step.continuesFrom)
      fail('cannot detach an accepted candidate successor')
    // During repair the map already names the new node, but the old checks still depend on its predecessor.
    const prior = state.definition.nodes.find(node => node.id === active)
      ?? state.definition.nodes.find(node => state.replacements?.[node.id] === active) ?? step
    const tail = branch(state.definition.nodes, prior)
    const saves = tail.filter(isSave).filter(save => (save !== prior || !isRepair(save)) && isPublication(state.definition.nodes, save, record))
    const kept = anchor ? branch(next.nodes, anchor) : []
    for (const check of checksFor(state, tail, saves)) {
      if (state.nodes[check.id].status !== 'pending') continue
      const expected = redirectWorkflowDependencies(check, state.replacements ?? {}) as ToolNode
      const current = kept.find(node => node.id === check.id)
      if (current?.kind !== 'tool' || !isDeepStrictEqual(expected.when, current.when)
        || expected.needs?.some(id => !current.needs?.includes(id)) || !sameCheck(record, expected, current))
        fail(`cannot remove or downgrade required check ${check.id}`)
    }
  }
}

function sameCheck(record: SettledExecutionRun | undefined, before: ToolNode, after: ToolNode) {
  if (isDeepStrictEqual(before.call, after.call)) return true
  if (before.call.name !== 'file.read' || after.call.name !== 'file.read') return false
  const { path: a, ...original } = fields(before.call.input), { path: b, ...updated } = fields(after.call.input)
  return samePath(record, a, b) && isDeepStrictEqual(original, updated)
}

function checkDirectWrite(nodes: WorkflowNode[], node: ToolNode, args: Fields, record?: SettledExecutionRun) {
  const declared = fields(node.call.input)
  const source = node.call.name === 'file.save' ? fields(fields(declared.source).$artifact) : fields(fields(declared.content).$ref)
  if (source.node && source.node !== node.continuesFrom && nodes.some(step => step.continuesFrom === source.node))
    fail('publication selects a superseded candidate')
  const step = nodes.find(item => item.continuesFrom && branch(nodes, item).some(child => child.id === node.id))
  const target = node.call.name === 'file.save' ? args.destination : writePath(args)
  if (!step && nodes.some(root => root.reviewFor && samePath(record, target, root.reviewFor)))
    fail('publication must continue the current candidate')
  return step
}

export function checkCandidateRevision(state: WorkflowState, next: WorkflowDefinition, evidence?: CandidateRevisionEvidence) {
  const previous = new Map(state.definition.nodes.map(node => [node.id, node]))
  if (!state.definition.nodes.some(node => node.reviewFor) && !next.nodes.some(node => node.continuesFrom)) return
  const record = evidence?.record, control = evidence && revisionControl(evidence)
  retainBranch(state, next, record)
  // Host repairs redirect pending dependencies before calling reviseWorkflow.
  const changed = (node: WorkflowNode) => {
    const old = previous.get(node.id)
    if (!old || !state.replacements || state.nodes[node.id].status !== 'pending') return !isDeepStrictEqual(old, node)
    return !isDeepStrictEqual(redirectWorkflowDependencies(old, state.replacements), node)
  }
  const pending = record && control && deriveTargets(record, unsettledForRevision(record, control), true)
  const claimed = new Set<string>()
  for (const step of next.nodes) {
    const from = step.continuesFrom
    if (!from) continue
    const tail = branch(next.nodes, step)
    const saves = tail.filter(isSave).filter(node => node !== step && isPublication(next.nodes, node, record)
      && (!state.nodes[node.id] || state.nodes[node.id].status === 'pending'))
    const modifying = changed(step)
    if (!modifying && (!saves.length || !(evidence ? tail : saves).some(changed))) continue
    if (!record || record.workflow !== state || !control || !pending)
      return fail('continuesFrom requires original revision evidence')
    const source = previous.get(from)
    const item = pending.find(item => item.nodeId === from || !modifying && item.nodeId === step.id)
    if (!source || !item?.canContinue || claimed.has(from) || modifying && !previous.has(step.id) && state.status !== 'completed')
      return fail(`${step.id} must continue the current candidate and its original receipt`)
    claimed.add(from)
    const original = data(receipt(record, source))
    if (step.kind === 'tool' && step.call.name === 'file.write' && !isRepair(step)) requirePublicationView(original)
    if (!validStep(record, next, item.target, source, original, step))
      fail('candidate step requires the original source, version and target')
    for (const save of saves) if (!validPublication(record, next, item.target, source, original, step, save))
      fail('candidate publication requires the selected source and target')
  }
  for (const save of next.nodes.filter(isSave).filter(changed))
    checkDirectWrite(next.nodes, save, fields(save.call.input), record)
}

export async function checkCandidateDispatch(graph: WorkflowState, node: WorkflowNode, call: ExecutionToolRecord['call'],
  settlement: () => Promise<SettledExecutionRun>) {
  const nodes = graph.definition.nodes
  if (node.kind !== 'tool' || call.name !== 'file.write' || !nodes.some(root => root.reviewFor)) return
  const args = fields(call.input), record = await settlement()
  const step = checkDirectWrite(nodes, node, args, record)
  if (!step || node.continuesFrom && isRepair(node) || !isPublication(nodes, node, record, args)) return
  const source = nodes.find(item => selects(fields(node.call.input).content, item.id, 'text'))
  const read = source && receipt(record, source), verified = data(read)
  requirePublicationView(verified)
  if (step.kind === 'tool' && isRepair(step)) {
    const repair = data(receipt(record, step))
    if (!samePath(record, repair.path, verified.path) || repair.afterVersion !== verified.version)
      fail('stale candidate source after repair')
  }
  if (read?.call.name !== 'file.read' || ordinaryToolRoute(call.name, args) !== 'file'
    || !completeText(verified) || verified.text !== args.content
    || changedSource(record, verified) || superseded(record, read, String(verified.version)))
    fail('stale candidate source; reread before publishing')
}

// Read the original host journal, including the worker's separate result call.
function receipt(record: SettledExecutionRun, node: WorkflowNode) {
  const state = record.workflow!.nodes[node.id]
  if (state?.status !== 'succeeded' || !state.runId || !state.callId) return
  const find = (run: string, call: string) => record.tools.find(t => owner(record, t) === run && t.callId === call
    && t.origin === 'host' && t.state === 'returned' && !t.notInvokedReason && !t.observationFailure)
  const result = find(state.resultRunId ?? state.runId, state.resultCallId ?? state.callId)
  if (!result || result.result?.kind !== 'read' || toolFailed(result.call.name, result.result)) return
  if (node.kind === 'worker') {
    const job = state.jobId, output = data(result), launch = data(find(state.runId, state.callId))
    if (!job || (launch.job ?? launch.jobId) !== job || (output.job ?? output.jobId) !== job
      || result.call.name !== 'file.read' || output.candidateComplete === false || fields(output.snapshot).candidateComplete === false
      || (output.status === 'read' ? output.verifiedBytes !== true : output.status !== 'ready')) return
  }
  return result
}

// An unpaged author view can still omit the records that apply manual edits.
function projectedAuthorText(value: Fields) {
  return value.view === 'author' && (value.authoring !== undefined || value.author !== undefined
    || value.omitted !== undefined || typeof value.text === 'string' && value.rawLength !== undefined && value.rawLength !== value.text.length)
}

function requirePublicationView(value: Fields) {
  if (projectedAuthorText(value)) fail('candidate omits author records; reread the same version with view:"raw" before publishing')
}

const completeRead = (value: Fields) => !value.dirty && !value.truncated && !value.offset
  && value.nextCursor === undefined && value.nextOffset === undefined && !projectedAuthorText(value)
const completeText = (value: Fields) => completeRead(value) && !!text(value.version)
  && typeof value.text === 'string' && (value.total === undefined || value.total === value.text.length)

function matchesWrittenText(source: Fields, content: unknown, version: string) {
  if (!completeText(source) || typeof content !== 'string' || content !== source.text) return false
  if (source.verifiedBytes) return version === 'sha256:' + source.version
  // The session token identifies a revision, not the bytes written to disk.
  if (text(source.version)?.startsWith('document:'))
    return version === 'sha256:' + createHash('sha256').update(content, 'utf8').digest('hex')
  return version === source.version
}

function candidateVersion(node: WorkflowNode, tool: ExecutionToolRecord) {
  const result = data(tool)
  if (node.kind === 'worker' && !result.verifiedBytes) {
    const artifacts = fields(result.snapshot ?? result).artifacts
    if (Array.isArray(artifacts)) return text(fields(artifacts.find(item => fields(item).name === node.product?.file)).digest)
    return
  }
  if (text(result.documentId) && text(result.epoch) && Number.isSafeInteger(result.revision)) return String(result.revision)
  return text(result.version) ?? text(result.afterVersion)
}

function sourceIdentity(source: Fields) {
  const token = text(source.version)?.match(/^document:([^:]+):([^:]+):(\d+)$/)
  return { documentId: text(source.documentId) ?? token?.[1], epoch: text(source.epoch) ?? token?.[2],
    revision: typeof source.revision === 'number' ? source.revision : token ? Number(token[3]) : undefined }
}

function changedSource(record: SettledExecutionRun, source: Fields) {
  const version = text(source.version), file = text(source.path)
  const { documentId: id, epoch, revision } = sourceIdentity(source)
  const currentId = id && (record.continuationDocumentIds?.get(id) ?? id)
  if (!currentId && (!version || !file)) return false
  return Object.entries(record.currentDocuments ?? {}).some(([documentId, live]) => {
    if (documentId === currentId && (epoch !== undefined && live.epoch !== epoch
      || revision !== undefined && live.revision !== revision)) return true
    if (!version) return false
    const bound = samePath(record, live.htmlPath, file)
    if (!bound && (documentId !== currentId || !version.startsWith('document:'))) return false
    if (live.dirty || file && live.htmlPath && !bound) return true
    if (!version.startsWith('document:')) return live.fileVersion !== version
    return sourceDocumentVersion({ documentId, ...live }) !== version
      || bound && source.fileVersion !== undefined && live.fileVersion !== source.fileVersion
  })
}

function operationTouches(record: SettledExecutionRun, name: string, operation: Fields, file: unknown) {
  if (operation.status === 'failed' || operation.status === 'cancelled') return false
  const matches = (item: unknown) => !!text(item) && isInsideRoot(pathKey(record, item), pathKey(record, file))
  const items = Array.isArray(operation.items) && operation.items.length ? operation.items : [operation]
  return items.map(fields).some(item => {
    if (item.status === 'failed' || item.status === 'cancelled') return false
    const copy = name === 'file.copy'
    return matches(item.targetPath) || !copy && matches(item.sourcePath)
      || Array.isArray(item.affectedPaths) && item.affectedPaths.some(value =>
        (!copy || !samePath(record, value, item.sourcePath)) && matches(value))
  })
}

// Later edits to the source do not revoke a delivery. Stop at its save receipt.
function superseded(record: SettledExecutionRun, tool: ExecutionToolRecord, version: string, until?: ExecutionToolRecord,
  previewVersion?: string) {
  const first = record.tools.indexOf(tool), end = until ? record.tools.indexOf(until) : record.tools.length
  if (first < 0 || end <= first) return true
  const prior = data(tool), file = prior.path, identity = sourceIdentity(prior)
  const { documentId: id, revision = Number(version) } = identity
  const documentId = (value: string) => record.continuationDocumentIds?.get(value) ?? value
  for (let index = first + 1; index < end; index++) {
    const later = record.tools[index]
    if (later.state !== 'returned' || later.notInvokedReason) continue
    const fact = data(later), sameFile = samePath(record, fact.path, file)
    if (sameFile && fact.status === 'unchanged' && !fact.dirty && text(fact.beforeVersion)
      && fact.beforeVersion === fact.afterVersion && (fact.afterVersion === version || fact.afterVersion === previewVersion)) continue
    if (text(file) && fact.operation && operationTouches(record, later.call.name, fields(fact.operation), file)) return true
    if (id) {
      if (sameFile && (later.call.name === 'file.read' || later.call.name === 'file.open')
        && (identity.epoch && fact.epoch && fact.epoch !== identity.epoch
          || typeof fact.revision === 'number' && fact.revision > revision)) return true
      const change = committedFact(later.call.name, later.result) ?? saveFact(later.call.name, later.result)
      if (change && (documentId(change.documentId) === documentId(id) || sameFile)) {
        const update = fields(change), epoch = update.epoch ?? fact.epoch
          ?? later.effectTargets?.find(target => target.documentId === change.documentId)?.epoch
        if (identity.epoch !== undefined && epoch !== undefined && epoch !== identity.epoch || update.dirty || fact.dirty
          || [update.revision, update.savedRevision, update.currentRevision].some(n => typeof n === 'number' && n > revision)) return true
      }
    }
    if (sameFile) {
      const observed = fact.afterVersion ?? fact.version
      if (fact.dirty || observed && observed !== version && observed !== previewVersion
        || ['file.patch', 'file.write'].includes(later.call.name) && (fact.saved || fact.status === 'written')) return true
    }
  }
  return false
}

type PendingTarget = {
  target: string; nodeId: string; revision: number; canContinue: boolean
  sourceId?: string; version?: string
}

export function workflowPendingTargets(record: SettledExecutionRun, unsettled?: boolean): PendingTarget[] {
  return deriveTargets(record, unsettled, false)
}

function deriveTargets(record: SettledExecutionRun, unsettled: boolean | undefined, revising: boolean): PendingTarget[] {
  const graph = record.workflow
  if (!graph || graph.definition.schemaVersion !== 2) return []
  const nodes = graph.definition.nodes
  const roots = nodes.filter(node => node.reviewFor && !node.continuesFrom)
  if (!roots.length) return []
  const ready = (graph.status === 'completed' || revising && graph.status === 'running')
    && !(unsettled ?? unresolvedToolFailures(record).length > 0) && !record.delegatedBy && !record.frozenReview
    && record.failure?.code !== 'creation-quality-unverified'
    && nodes.every(node => graph.replacements?.[node.id] || ['succeeded', 'skipped'].includes(graph.nodes[node.id]?.status)
      || revising && graph.nodes[node.id]?.status === 'pending')
  const pending: PendingTarget[] = []
  targets: for (const root of roots) {
    const target = root.reviewFor!, id = workflowReplacementTarget(graph, root.id)
    if (graph.nodes[id].status !== 'succeeded') continue
    let current = nodes.find(node => node.id === id)!
    let original = receipt(record, current), version = original && candidateVersion(current, original)
    let canContinue = ready
    while (original && version) {
      const step = nodes.find(node => node.continuesFrom === current.id && graph.nodes[node.id].status === 'succeeded')
      if (!step) break
      const successor = receipt(record, step)
      if (!successor || superseded(record, original, version, successor)) { canContinue = false; break }
      const prior = data(original), result = data(successor)
      if (step.kind === 'tool' && isRepair(step) && (result.beforeVersion !== prior.version
        || !text(result.afterVersion) || !samePath(record, result.path, prior.path))) { canContinue = false; break }
      if (step.kind === 'tool' && step.call.name === 'project.edit' &&
        (result.documentId !== prior.documentId || result.epoch !== prior.epoch || result.beforeRevision !== prior.revision
          || successor.hostExpectedDocument && !isDeepStrictEqual(successor.hostExpectedDocument, pageIdentity(prior)))) {
        canContinue = false
        break
      }
      if (published(record, target, current, step, original, successor)) continue targets
      if (isSave(step) && !isRepair(step)) { canContinue = false; break }
      current = step
      original = successor
      version = candidateVersion(current, original)
    }
    const stale = changedSource(record, data(original)) || original && version && superseded(record, original, version)
    pending.push({ target, nodeId: current.id, revision: graph.revision, canContinue: canContinue && !!version && !stale,
      ...(original && { sourceId: `run:${owner(record, original)}:tool:${encodeURIComponent(original.callId)}`, version }) })
  }
  return pending
}

// A disk version and a preview revision can describe the same saved HTML.
function workspacePreview(record: SettledExecutionRun, tool: ExecutionToolRecord, version: string, checks: ToolNode[]) {
  const saved = data(tool), matches = (file: unknown) => samePath(record, saved.path, file)
  const identity = pageIdentity(fields(fields(saved.effectiveDraft).identity)) ?? pageIdentity(fields(saved.identity)) ?? pageIdentity(saved)
  let preview = identity ? sourceDocumentVersion(identity) : saved.afterVersion ? text(saved.version) : undefined
  for (const [documentId, live] of Object.entries(record.currentDocuments ?? {})) {
    const current = sourceDocumentVersion({ documentId, ...live }), bound = matches(live.htmlPath)
    if (!bound && documentId !== saved.documentId && !preview?.startsWith(`document:${documentId}:`)) {
      // Older sessions without a file binding need both a path-bound frame and a clean reread.
      if (preview || live.htmlPath || live.fileVersion) continue
      const results = checks.map(check => receipt(record, check))
      if (!results.some(read => read?.call.name === 'file.read' && matches(data(read).path)
        && data(read).dirty === false && data(read).version === current && completeRead(data(read)))) continue
      if (!results.some(view => view?.call.name === 'view.check' && matches(fields(view.call.input).path)
        && framesOf([], view.result).some(frame => {
          const seen = pageIdentity(frame?.identity)
          return seen && matches(frame?.path) && sourceDocumentVersion(seen) === current
        }))) continue
    }
    if (live.dirty || live.htmlPath && !bound || bound && live.fileVersion !== version && current !== version
      || preview && preview !== current) return false
    preview = current
  }
  return preview
}

function passedCheck(record: SettledExecutionRun, check: ToolNode, savedTool: ExecutionToolRecord,
  version: string | undefined, doc: ReturnType<typeof saveFact>, preview?: string) {
  const result = receipt(record, check)
  if (!result || record.tools.indexOf(result) <= record.tools.indexOf(savedTool)) return false
  const fact = data(result), saved = data(savedTool)
  const matches = (value: unknown) => samePath(record, value, saved.path)
  const matchesVersion = (value: unknown) => !!text(value) && (value === version || value === preview)
  const samePage = (identity: Fields) => {
    const id = pageIdentity(identity)
    return !!id && (doc ? id.documentId === doc.documentId && id.epoch === doc.epoch && id.revision === doc.savedRevision
      : sourceDocumentVersion(id) === preview)
  }
  if (result.call.name === 'file.read') {
    if (check.call.name !== 'file.read' || !completeRead(fact)) return false
    const content = fields(savedTool.call.input).content
    if (!doc && typeof content === 'string' && fact.text !== undefined && (!completeText(fact) || fact.text !== content)) return false
    return doc ? samePage(fact) && (!doc.path || matches(fact.path))
      : ordinaryToolRoute(result.call.name, result.call.input) === 'file' && matches(fact.path) && matchesVersion(fact.version)
  }
  if (result.call.name === 'file.grep') {
    if (doc || check.call.name !== 'file.grep' || ordinaryToolRoute(result.call.name, result.call.input) !== 'file'
      || fact.dirty || fact.error || fact.failedCount || Array.isArray(fact.failed) && fact.failed.length) return false
    return [fact.matches, fact.handEdits].some(hits => Array.isArray(hits)
      && hits.some(hit => matches(fields(hit).path) && matchesVersion(fields(hit).version)))
  }
  const playback = viewCheckReceipt(result)
  if (playback?.status !== 'passed') return false
  const frames = framesOf([], result.result).map(fields)
  const identities = frames.filter(frame => frame.identity).map(frame => fields(frame.identity))
  if (frames.some(frame => frame.dirty) || !identities.every(samePage)
    || playback.steps.some(step => step.before && !samePage(fields(step.before)))) return false
  if (doc) return identities.length > 0
  const request = fields(result.call.input), requested = request.path
  if (!version || request.project !== undefined || requested !== undefined && !matches(requested)) return false
  const evidence = [...frames, ...identities]
  if (!matches(requested) && !evidence.some(frame => matches(frame.path)) && !identities.length) return false
  return evidence.every(frame => !frame.dirty && frame.project === undefined
    && frame.source !== 'project' && frame.source !== 'isolated-published' && (frame.path === undefined || matches(frame.path))
    && (frame.version === undefined || matchesVersion(frame.version)) && (frame.fileVersion === undefined || frame.fileVersion === version))
    && (evidence.some(frame => frame.version === version || frame.fileVersion === version) || identities.length > 0)
}

function published(record: SettledExecutionRun, target: string, before: WorkflowNode, step: WorkflowNode,
  original: ExecutionToolRecord, successor: ExecutionToolRecord) {
  const graph = record.workflow!, tail = branch(graph.definition.nodes, step)
  const matches = (a: unknown, b: unknown) => samePath(record, a, b)
  for (const node of tail.filter(isSave)) {
    if (node === step && isRepair(node)) continue
    const tool = receipt(record, node)
    if (!tool || node !== step && (record.tools.indexOf(tool) <= record.tools.indexOf(successor)
      || !validPublication(record, graph.definition, target, before, data(original), step, node))) continue
    const saved = data(tool), actual = fields(tool.call.input), doc = saveFact(tool.call.name, tool.result)
    if (saved.purpose === 'assembly') continue
    let version: string | undefined
    if (doc) {
      const applied = data(successor), current = record.currentDocuments?.[record.continuationDocumentIds?.get(doc.documentId) ?? doc.documentId]
      if (!currentSave(doc) || doc.documentId !== target || !doc.epoch || applied.documentId !== doc.documentId
        || applied.epoch !== doc.epoch || applied.revision !== doc.savedRevision
        || current && (current.dirty || current.epoch !== doc.epoch || current.revision !== doc.savedRevision)
        || superseded(record, tool, String(doc.savedRevision))) continue
    } else if (node.call.name === 'file.save') {
      const producer = node === step ? before : step, sealed = node === step ? original : successor
      const digest = candidateVersion(producer, sealed), product = plannedWorkflowProduct(graph.definition, node)
      version = text(saved.version)
      if (!digest || version !== 'sha256:' + digest || !matches(saved.path, target) || saved.status !== 'written'
        || saved.sourceKind !== 'delegation' || saved.sourceId !== graph.nodes[producer.id].jobId + '@' + product?.file
        || !matches(product?.file, target)) continue
    } else {
      version = text(saved.afterVersion)
      if (!version || !matches(saved.path, target) || ordinaryToolRoute(tool.call.name, actual) !== 'file'
        || saved.saved !== true || saved.dirty || fields(saved.operation).status !== 'success' && saved.status !== 'written') continue
      const source = [before, ...tail].find(item => selects(fields(node.call.input).content, item.id, 'text'))
      const read = source && receipt(record, source), verified = data(read)
      if (!read || !matchesWrittenText(verified, actual.content, version)
        || superseded(record, read, String(verified.version), tool)) continue
      if (step !== node && (record.tools.indexOf(read) <= record.tools.indexOf(successor)
        || !matches(verified.path, data(successor).path) || data(successor).afterVersion !== verified.version)) continue
    }
    const checks = checksFor(graph, tail, [node])
    const preview = version ? workspacePreview(record, tool, version, checks) : undefined
    if (preview === false || version && superseded(record, tool, version, undefined, preview)) continue
    if (checks.every(check => passedCheck(record, check, tool, version, doc, preview))) return true
  }
  return false
}
