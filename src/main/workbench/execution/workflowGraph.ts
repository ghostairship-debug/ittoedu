import type { WorkflowCondition, WorkflowDefinition, WorkflowJsonValue, WorkflowNode, WorkflowNodeState, WorkflowState } from '../../../shared/workbench/workflow'
import { taskCapabilitySelectionSchema } from '../../../shared/workbench/taskCapabilities'
import { materialHandoffSchema } from '../../../shared/workbench/studioMaterials'
import { workflowProductFormat, workflowProductSchema, workflowProductValidatedOnSave, workflowWorkerExecutorSchema } from '../../../core/tools/WorkflowIntent'
import { workflowArtifactSource } from './workflowArtifacts'
import { workflowInputSchema } from '../../../core/tools/WorkflowTools'
import { bindCandidatePlan, checkCandidateLinks, checkCandidateRevision, type CandidateRevisionEvidence } from './workflowPendingTargets'
import { creationHostReferences, validateCreationHostNode } from './creationWorkflow'

type JsonObject = { [key: string]: WorkflowJsonValue }
type OutputSelector = Pick<WorkflowCondition, 'node' | 'path'>
export type WorkflowOutputResolver = (nodeId: string) => unknown
const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor'])
const own = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key)

function fail(message: string): never { throw new Error(`Workflow: ${message}`) }
function isObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Check before cloning: JSON.stringify would silently discard invalid values or invoke getters. */
function json(value: unknown, label: string, ancestors = new Set<object>()): WorkflowJsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'object' || value === null || (!Array.isArray(value) && !isObject(value))) fail(`${label} must be JSON data`)
  if (ancestors.has(value)) fail(`${label} contains a circular value`)
  if (Object.getOwnPropertySymbols(value).length) fail(`${label} contains symbol keys`)
  ancestors.add(value)
  try {
    if (Array.isArray(value)) return Array.from({ length: value.length }, (_, index) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
      if (!descriptor || !('value' in descriptor)) fail(`${label}[${index}] must be a JSON value`)
      return json(descriptor.value, `${label}[${index}]`, ancestors)
    })
    return Object.fromEntries(Object.keys(value).map(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!
      if (!('value' in descriptor)) fail(`${label}.${key} cannot be an accessor`)
      return [key, json(descriptor.value, `${label}.${key}`, ancestors)]
    }))
  } finally { ancestors.delete(value) }
}

function object(value: unknown, label: string, allowed?: readonly string[]): JsonObject {
  if (!isObject(value)) fail(`${label} must be an object`)
  if (allowed) for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`${label} has unsupported field ${key}`)
  return value as JsonObject
}
function string(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim()) fail(`${label} must be a non-empty string`)
}
function identity(value: unknown, label: string): asserts value is string {
  string(value, label)
  if (forbiddenKeys.has(value)) fail(`${label} cannot use a prototype key`)
}
function selector(value: unknown, label: string, condition = false): OutputSelector {
  const result = object(value, label, condition ? ['node', 'path', 'equals'] : ['node', 'path'])
  identity(result.node, `${label}.node`)
  if (own(result, 'path')) {
    if (!Array.isArray(result.path) || result.path.some(key => typeof key !== 'string' || forbiddenKeys.has(key))) fail(`${label}.path must contain safe own-property names`)
  }
  if (condition && !own(result, 'equals')) fail(`${label}.equals is required`)
  return result as unknown as OutputSelector
}
function references(value: WorkflowJsonValue, label: string): OutputSelector[] {
  if (Array.isArray(value)) return value.flatMap((entry, index) => references(entry, `${label}[${index}]`))
  if (!isObject(value)) return []
  if (own(value, '$artifact')) {
    object(value, label, ['$artifact'])
    return [{ node: artifactSelector(value.$artifact, label).node }]
  }
  if (own(value, '$ref')) {
    object(value, label, ['$ref'])
    return [selector(value.$ref, `${label}.$ref`)]
  }
  return Object.entries(value).flatMap(([key, entry]) => references(entry as WorkflowJsonValue, `${label}.${key}`))
}

function artifactSelector(value: unknown, label: string): { node: string; name?: string } {
  const result = object(value, label, ['node', 'name'])
  identity(result.node, `${label}.node`)
  if (own(result, 'name')) string(result.name, `${label}.name`)
  return result as unknown as { node: string; name?: string }
}

/** The public graph schema predates host handoff metadata. Keep its strict
 * control envelope and validate the two V2 references with the graph itself. */
export function parseWorkflowControl(raw: unknown, replacements?: WorkflowState['replacements']) {
  if (isObject(raw) && (raw.action === 'revise' || raw.action === 'start') && isObject(raw.definition) && Array.isArray(raw.definition.nodes)
    && raw.definition.nodes.some(node => isObject(node) && ('reviewFor' in node || 'continuesFrom' in node))) {
    const definition = validateWorkflowDefinition(raw.definition, 'execution', replacements)
    const nodes = definition.nodes.map(({ reviewFor, continuesFrom, ...node }) => node)
    const input = workflowInputSchema.parse({ ...raw, definition: { ...definition, nodes } })
    if ('definition' in input) return { ...input, definition }
  }
  return workflowInputSchema.parse(raw)
}

export function validateWorkflowDefinition(value: unknown, purpose: 'execution' | 'history' = 'execution',
  replacements?: WorkflowState['replacements']): WorkflowDefinition {
  const definition = object(json(value, 'definition'), 'definition', ['schemaVersion', 'name', 'nodes'])
  if (definition.schemaVersion !== 1 && definition.schemaVersion !== 2) fail('unsupported schemaVersion')
  string(definition.name, 'name')
  if (!Array.isArray(definition.nodes) || !definition.nodes.length) fail('nodes must be a non-empty array')
  const byId = new Map<string, WorkflowNode>(), selectors = new Map<string, OutputSelector[]>()
  for (const raw of definition.nodes) {
    const node = object(raw, 'node', ['id', 'label', 'kind', 'needs', 'when', 'task', 'call', 'shared', 'inputs', 'delegation', 'product', 'capabilityProfile', 'skills', 'executor', 'singlePass', 'materialHandoff', 'reviewFor', 'continuesFrom'])
    for (const key of ['reviewFor', 'continuesFrom']) if (own(node, key)) {
      if (definition.schemaVersion !== 2) fail(`${key} requires schemaVersion 2`)
      identity(node[key], key)
    }
    if (own(node, 'materialHandoff') && (node.kind !== 'worker' || node.executor || !materialHandoffSchema.safeParse(node.materialHandoff).success))
      fail('invalid native worker material handoff')
    identity(node.id, 'node.id')
    if (own(node, 'label')) string(node.label, 'node.label')
    if (own(node, 'product') && node.kind !== 'worker') fail('Only a worker can declare a product contract')
    if (own(node, 'singlePass') && (node.kind !== 'worker' || node.singlePass !== true || node.executor
      || !isObject(node.delegation) || node.delegation.delivery !== 'text'))
      fail('singlePass requires a native text worker')
    if (byId.has(node.id)) fail(`duplicate node ${node.id}`)
    if (own(node, 'needs') && (!Array.isArray(node.needs) || node.needs.some(id => typeof id !== 'string' || !id.trim()))) fail(`${node.id}.needs must be node IDs`)
    const needs = (node.needs ?? []) as string[]
    if (new Set(needs).size !== needs.length) fail(`${node.id}.needs contains a duplicate dependency`)
    if (needs.includes(node.id)) fail(`${node.id} cannot depend on itself`)
    const refs: OutputSelector[] = []
    if (own(node, 'when')) refs.push(selector(node.when, `${node.id}.when`, true))
    if (node.kind === 'agent') {
      if (definition.schemaVersion !== 1) fail(`${node.id}: agent phases belong to legacy schemaVersion 1; use an isolated worker in version 2`)
      string(node.task, `${node.id}.task`)
      if (own(node, 'call')) fail(`${node.id}: agent nodes cannot contain a tool call`)
    } else if (node.kind === 'tool') {
      if (own(node, 'task')) fail(`${node.id}: tool nodes cannot contain an agent task`)
      const call = object(node.call, `${node.id}.call`, ['name', 'input'])
      string(call.name, `${node.id}.call.name`)
      if (!own(call, 'input')) fail(`${node.id}.call.input is required`)
      refs.push(...references(call.input, `${node.id}.call.input`))
      refs.push(...creationHostReferences(node as unknown as WorkflowNode).map(node => ({ node })))
    } else if (node.kind === 'worker') {
      if (definition.schemaVersion !== 2) fail(`${node.id}: isolated workers require schemaVersion 2`)
      string(node.task, `${node.id}.task`)
      if (own(node, 'call')) fail(`${node.id}: worker nodes cannot contain a tool call`)
      if (own(node, 'shared')) string(node.shared, `${node.id}.shared`)
      if (own(node, 'product')) workflowProductSchema.parse(node.product)
      if (own(node, 'executor')) workflowWorkerExecutorSchema.parse(node.executor)
      taskCapabilitySelectionSchema.parse({ ...(own(node, 'capabilityProfile') ? { capabilityProfile: node.capabilityProfile } : {}),
        ...(own(node, 'skills') ? { skills: node.skills } : {}) })
      if (own(node, 'inputs')) refs.push(...references(node.inputs, `${node.id}.inputs`))
      if (own(node, 'delegation')) {
        object(node.delegation, `${node.id}.delegation`, ['delivery', 'outputs', 'target', 'sources', 'sourceVersion', 'model', 'role'])
        refs.push(...references(node.delegation, `${node.id}.delegation`))
      }
    } else fail(`${node.id}: unsupported node kind`)
    if (node.kind !== 'worker' && ['shared', 'inputs', 'delegation', 'capabilityProfile', 'skills', 'executor'].some(key => own(node, key)))
      fail(`${node.id}: worker context fields require an isolated worker`)
    byId.set(node.id, node as unknown as WorkflowNode)
    selectors.set(node.id, refs)
  }
  const visiting = new Set<string>(), ancestors = new Map<string, Set<string>>()
  const visit = (id: string): Set<string> => {
    const known = ancestors.get(id)
    if (known) return known
    if (visiting.has(id)) fail(`dependency cycle at ${id}`)
    const node = byId.get(id)
    if (!node) fail(`unknown dependency ${id}`)
    visiting.add(id)
    const result = new Set<string>()
    for (const dependency of node.needs ?? []) {
      result.add(dependency)
      for (const ancestor of visit(dependency)) result.add(ancestor)
    }
    visiting.delete(id)
    ancestors.set(id, result)
    return result
  }
  for (const id of byId.keys()) {
    const dependencies = visit(id)
    for (const ref of selectors.get(id)!) if (!dependencies.has(ref.node)) fail(`${id} references ${ref.node} outside its transitive dependencies`)
    validateCreationHostNode(byId.get(id)!, byId, purpose)
  }
  checkCandidateLinks(byId, replacements)
  return definition as unknown as WorkflowDefinition
}

export function createWorkflow(definition: WorkflowDefinition): WorkflowState {
  const checked = validateWorkflowDefinition(definition)
  if (checked.nodes.some(node => node.continuesFrom)) fail('continuesFrom requires an accepted revision')
  return { definition: checked, revision: 1, status: 'running', nodes: Object.fromEntries(checked.nodes.map(node => [node.id, { status: 'pending' }])) }
}

export function validateWorkflowState(value: unknown, purpose: 'execution' | 'history' = 'execution'): WorkflowState {
  const state = object(json(value, 'state'), 'state', ['definition', 'revision', 'status', 'nodes', 'activeNodeId', 'reviewedInput', 'runtime', 'replacements'])
  const definition = validateWorkflowDefinition(state.definition, purpose, state.replacements as WorkflowState['replacements'])
  if (!Number.isSafeInteger(state.revision) || (state.revision as number) < 1) fail('revision must be a positive safe integer')
  if (!['running', 'paused', 'completed', 'exited'].includes(state.status as string)) fail('invalid workflow status')
  if (own(state, 'runtime')) {
    const runtime = object(state.runtime, 'runtime', ['kind', 'ownerRunId', 'threadId'])
    if (runtime.kind !== 'langgraph' || definition.schemaVersion !== 2) fail('invalid workflow runtime')
    string(runtime.ownerRunId, 'runtime.ownerRunId'); string(runtime.threadId, 'runtime.threadId')
  }
  if (own(state, 'reviewedInput')) {
    const reviewed = object(state.reviewedInput, 'reviewedInput', ['runId', 'steeringCount'])
    string(reviewed.runId, 'reviewedInput.runId')
    if (!Number.isSafeInteger(reviewed.steeringCount) || (reviewed.steeringCount as number) < 0) fail('reviewedInput.steeringCount must be a non-negative safe integer')
  }
  const nodes = object(state.nodes, 'state.nodes', definition.nodes.map(node => node.id))
  for (const definitionNode of definition.nodes) {
    const node = object(nodes[definitionNode.id], `state.nodes.${definitionNode.id}`, ['status', 'attempt', 'callId', 'resultCallId', 'resultRunId', 'jobId', 'childRunId', 'runId', 'messageIndex', 'startedMessageIndex', 'requestId', 'startedAt', 'finishedAt', 'output', 'error', 'reason', 'failureKind'])
    if (own(node, 'failureKind') && !['business', 'protocol', 'permission', 'unknown'].includes(node.failureKind as string)) fail('Invalid workflow failure kind')
    if (!['pending', 'running', 'succeeded', 'failed', 'skipped'].includes(node.status as string)) fail(`invalid node status for ${definitionNode.id}`)
    if (state.status === 'exited' && (node.status === 'pending' || node.status === 'running'))
      fail('exited workflow cannot have pending or running nodes')
    for (const key of ['callId', 'resultCallId', 'resultRunId', 'jobId', 'childRunId', 'runId', 'requestId']) if (own(node, key)) string(node[key], `${definitionNode.id}.${key}`)
    for (const key of ['error', 'reason']) if (own(node, key) && typeof node[key] !== 'string') fail(`${definitionNode.id}.${key} must be a string`)
    for (const key of ['attempt', 'messageIndex', 'startedMessageIndex']) if (own(node, key) && (!Number.isSafeInteger(node[key]) || (node[key] as number) < 0)) fail(`${definitionNode.id}.${key} must be a non-negative safe integer`)
    for (const key of ['startedAt', 'finishedAt']) if (own(node, key) && (typeof node[key] !== 'number' || node[key] < 0)) fail(`${definitionNode.id}.${key} must be a non-negative timestamp`)
    if (node.status === 'pending' && Object.keys(node).some(key => !['status', 'attempt', 'reason'].includes(key))) fail(`${definitionNode.id}: pending node cannot carry execution receipts`)
    if (node.status === 'skipped' && (own(node, 'callId') || own(node, 'output'))) fail(`${definitionNode.id}: skipped node cannot carry a tool receipt or output`)
  }
  if (own(state, 'activeNodeId')) {
    identity(state.activeNodeId, 'activeNodeId')
    if (definition.nodes.find(node => node.id === state.activeNodeId)?.kind !== 'agent' || object(nodes[state.activeNodeId], 'active node').status !== 'running') fail('activeNodeId must identify a running agent node')
  }
  const checked = { ...state, definition } as unknown as WorkflowState
  for (const { continuesFrom } of definition.nodes) if (continuesFrom) {
    const source = checked.nodes[workflowReplacementTarget(checked, continuesFrom)]
    if (checked.revision === 1 || source.status !== 'succeeded' || !source.runId || !source.callId)
      fail('continuesFrom requires an original candidate receipt')
  }
  validateWorkflowReplacements(checked)
  if (checked.status === 'completed' && checked.definition.nodes.some(node => !workflowNodeComplete(checked, node.id)))
    fail('completed workflow has unfinished or failed nodes')
  return checked
}

/** An explicit handback retires only unstarted work and the current main-author
 * phase. Admitted tools and workers must settle against their original receipts. */
export function exitWorkflow(state: WorkflowState): WorkflowState {
  if (state.status === 'exited') return state
  const { activeNodeId, ...previous } = state
  const nodes = { ...state.nodes }
  for (const [id, node] of Object.entries(nodes)) {
    if (node.status === 'running' && id !== activeNodeId) fail(`cannot exit while ${id} is running`)
    if (node.status === 'pending' || id === activeNodeId)
      nodes[id] = { ...node, status: 'skipped', reason: '已退出工作流，由主助手直接接手。' }
  }
  return validateWorkflowState({ ...previous, revision: state.revision + 1, status: 'exited', nodes })
}

/** Follow host-owned relations only; raw plans cannot supply replacement state. */
export function workflowReplacementTarget(state: Pick<WorkflowState, 'replacements'>, id: string): string {
  const seen = new Set<string>()
  while (state.replacements && own(state.replacements, id)) {
    if (seen.has(id)) fail('replacement cycle')
    seen.add(id); id = state.replacements[id]
  }
  return id
}

/** A replacement must actually succeed. Skipping it never clears the old failure. */
export function workflowNodeComplete(state: WorkflowState, id: string): boolean {
  const target = workflowReplacementTarget(state, id)
  const replacement = target !== id || Object.values(state.replacements ?? {}).includes(id)
  return state.nodes[target]?.status === 'succeeded' || !replacement && state.nodes[target]?.status === 'skipped'
}

function validateWorkflowReplacements(state: WorkflowState): void {
  if (!state.replacements) return
  const replacements = object(state.replacements, 'replacements')
  const definitions = new Map(state.definition.nodes.map(node => [node.id, node]))
  if (new Set(Object.values(replacements)).size !== Object.keys(replacements).length)
    fail('each failed check requires its own replacement')
  for (const [before, after] of Object.entries(replacements)) {
    identity(before, 'replaced node'); identity(after, 'replacement node')
    if (definitions.get(before)?.kind !== 'tool' || definitions.get(after)?.kind !== 'tool'
      || state.nodes[before]?.status !== 'failed' || !state.nodes[before].runId || !state.nodes[before].callId)
      fail('replacement must retain an original failed tool receipt and a tool successor')
    workflowReplacementTarget(state, before)
  }
  for (const node of state.definition.nodes) {
    if (!['pending', 'running'].includes(state.nodes[node.id].status)) continue
    const dependencies = [...node.needs ?? [], ...workflowReferencedNodes(node), ...(node.when ? [node.when.node] : [])]
    if (dependencies.some(id => own(replacements, id))) fail(`${node.id} still depends on a replaced failed check`)
  }
}

/** Redirect only protocol selectors/dependency edges; author strings remain unchanged. */
export function redirectWorkflowDependencies(node: WorkflowNode, replacements: Record<string, string>): WorkflowNode {
  const target = (id: string) => workflowReplacementTarget({ replacements }, id)
  const rewrite = (value: unknown): any => {
    if (Array.isArray(value)) return value.map(rewrite)
    if (!isObject(value)) return value
    for (const selector of ['$ref', '$artifact']) if (own(value, selector)) {
      const reference = value[selector] as { node: string }
      return { [selector]: { ...reference, node: target(reference.node) } }
    }
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, rewrite(entry)]))
  }
  return { ...node,
    ...(node.needs ? { needs: [...new Set(node.needs.map(target))] } : {}),
    ...(node.when ? { when: { ...node.when, node: target(node.when.node) } } : {}),
    ...(node.kind === 'tool' ? { call: { ...node.call, input: rewrite(node.call.input) } } : {}),
    ...(node.kind === 'worker' && node.inputs !== undefined ? { inputs: rewrite(node.inputs) } : {}),
    ...(node.kind === 'worker' && node.delegation !== undefined ? { delegation: rewrite(node.delegation) } : {}),
  }
}

function equal(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((entry, index) => equal(entry, right[index]))
  if (!isObject(left) || !isObject(right)) return false
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every(key => {
    const a = Object.getOwnPropertyDescriptor(left, key), b = Object.getOwnPropertyDescriptor(right, key)
    return a && b && 'value' in a && 'value' in b && equal(a.value, b.value)
  })
}

export function reviseWorkflow(state: WorkflowState, definition: WorkflowDefinition, expectedRevision: number, reason: string,
  evidence?: CandidateRevisionEvidence): WorkflowState {
  if (state.revision !== expectedRevision) fail(`revision conflict: expected ${expectedRevision}, current ${state.revision}`)
  string(reason, 'revision reason') // The engine keeps the reason in the existing tool receipt.
  if (!Number.isSafeInteger(state.revision + 1)) fail('revision exceeds safe integer range')
  const next = validateWorkflowDefinition(bindCandidatePlan(state, definition, evidence), 'execution', state.replacements)
  const nextById = new Map(next.nodes.map(node => [node.id, node]))
  if (next.schemaVersion !== state.definition.schemaVersion) fail('cannot change the runtime of an existing workflow')
  for (const node of state.definition.nodes) {
    const status = state.nodes[node.id].status
    if (status !== 'pending' && !equal(node, nextById.get(node.id))) fail(`cannot rewrite or remove already settled/started node ${node.id}`)
    if ((status === 'running' || status === 'succeeded') && node.kind === 'worker' && node.product && workflowProductFormat(node.product)
      && state.nodes[`${node.id}:save`]?.status !== 'succeeded' && workflowProductValidatedOnSave(state.definition, node)
      && !workflowProductValidatedOnSave(next, node)) fail(`cannot bypass the pending product validation and publication for ${node.id}`)
  }
  checkCandidateRevision(state, next, evidence)
  const nodes: Record<string, WorkflowNodeState> = Object.fromEntries(next.nodes.map(node => [node.id, state.nodes[node.id] ? { ...state.nodes[node.id] } : { status: 'pending' }]))
  return validateWorkflowState({ ...state, definition: next, revision: state.revision + 1, nodes,
    status: state.status === 'completed' && Object.values(nodes).some(node => node.status === 'pending') ? 'running' : state.status })
}

function outputAt(ref: OutputSelector, resolveOutput: WorkflowOutputResolver): unknown {
  let value = resolveOutput(ref.node)
  if (value === undefined) fail(`output unavailable for ${ref.node}`)
  for (const key of ref.path ?? []) {
    if (forbiddenKeys.has(key)) fail('output path cannot traverse prototype keys')
    if (value === null || typeof value !== 'object') fail(`output path unavailable: ${ref.node}.${ref.path?.join('.')}`)
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor || !('value' in descriptor) || descriptor.value === undefined) fail(`output path unavailable: ${ref.node}.${ref.path?.join('.')}`)
    value = descriptor.value
  }
  return value
}

/** Computes a frontier without dispatching tools or mutating the run's checkpoint. */
export function readyWorkflowNodes(state: WorkflowState, resolveOutput: WorkflowOutputResolver): { ready: WorkflowNode[]; skipped: string[] } {
  if (state.status !== 'running') return { ready: [], skipped: [] }
  const skipped = new Set<string>()
  const status = (id: string) => skipped.has(id) ? 'skipped' : state.nodes[id]?.status
  let changed: boolean
  do {
    changed = false
    for (const node of state.definition.nodes) {
      if (status(node.id) !== 'pending' || !(node.needs ?? []).every(id => ['succeeded', 'skipped'].includes(status(id) ?? ''))) continue
      const missingInput = node.kind === 'tool' && references(node.call.input as WorkflowJsonValue, node.id).some(ref => status(ref.node) === 'skipped')
      const conditionFailed = node.when && (status(node.when.node) === 'skipped' || !equal(outputAt(node.when, resolveOutput), node.when.equals))
      if (missingInput || conditionFailed) { skipped.add(node.id); changed = true }
    }
  } while (changed)
  return { ready: state.definition.nodes.filter(node => status(node.id) === 'pending' && (node.needs ?? []).every(id => ['succeeded', 'skipped'].includes(status(id) ?? ''))), skipped: [...skipped] }
}

export function resolveWorkflowInput(value: unknown, resolveOutput: WorkflowOutputResolver): unknown {
  const checked = json(value, 'input')
  const resolve = (entry: WorkflowJsonValue): WorkflowJsonValue => {
    if (Array.isArray(entry)) return entry.map(resolve)
    if (!isObject(entry)) return entry
    if (own(entry, '$artifact')) {
      object(entry, 'artifact reference', ['$artifact'])
      const selected = artifactSelector(entry.$artifact, 'input.$artifact')
      return workflowArtifactSource(resolveOutput(selected.node), selected.name)
    }
    if (own(entry, '$ref')) {
      object(entry, 'input reference', ['$ref'])
      return json(outputAt(selector(entry.$ref, 'input.$ref'), resolveOutput), 'referenced output')
    }
    return Object.fromEntries(Object.entries(entry).map(([key, item]) => [key, resolve(item as WorkflowJsonValue)]))
  }
  return resolve(checked)
}

/** Evaluate one node already admitted by the graph kernel; this is not a scheduler. */
export function workflowNodeSkipReason(node: WorkflowNode, state: WorkflowState, resolveOutput: WorkflowOutputResolver): string | undefined {
  const inputs = node.kind === 'tool' ? [node.call.input] : node.kind === 'worker'
    ? [node.inputs, node.delegation].filter(value => value !== undefined) : []
  if (inputs.some(value => references(value as WorkflowJsonValue, node.id).some(ref => state.nodes[ref.node]?.status === 'skipped')))
    return '引用的输入分支未被选择'
  if (node.when && (state.nodes[node.when.node]?.status === 'skipped' || !equal(outputAt(node.when, resolveOutput), node.when.equals)))
    return '条件分支未被选择'
  return undefined
}

/** Explicit result references already validated against transitive dependencies. */
export function workflowReferencedNodes(node: WorkflowNode): string[] {
  const inputs = node.kind === 'tool' ? [node.call.input] : node.kind === 'worker'
    ? [node.inputs, node.delegation].filter(value => value !== undefined) : []
  return [...new Set([...inputs.flatMap(value => references(value as WorkflowJsonValue, node.id).map(ref => ref.node)), ...creationHostReferences(node)])]
}
