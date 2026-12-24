import { createHash } from 'node:crypto'
import { Annotation, Command, END, START, StateGraph, interrupt, type StateSnapshot } from '@langchain/langgraph'
import type { WorkflowNode, WorkflowState } from '../../../shared/workbench/workflow'
import type { ExecutionRunStore } from './ExecutionRunStore'
import { RunStoreCheckpointSaver } from './RunStoreCheckpointSaver'
import { validateWorkflowDefinition, workflowNodeComplete, workflowNodeSkipReason, type WorkflowOutputResolver } from './workflowGraph'

type Route = 'execute' | 'skip' | 'done' | 'hold'
interface NodeFact { route: Route; reason?: string }
const RuntimeFacts = Annotation.Root({
  // Only scheduling decisions are checkpointed. Original tool/worker payloads
  // remain in the Engine's receipts and are selected through resolveOutput.
  facts: Annotation<Record<string, NodeFact>>({ reducer: (left, right) => ({ ...left, ...right }), default: () => ({}) }),
})
type FactState = typeof RuntimeFacts.State
type FactUpdate = typeof RuntimeFacts.Update
const builder = () => new StateGraph<typeof RuntimeFacts.spec, FactState, FactUpdate, string>(RuntimeFacts)
const key = (id: string) => createHash('sha256').update(id).digest('hex')
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)

export interface LangGraphWorkflowRun {
  workflow: WorkflowState
  checkpointOwnerRunId: string
  threadId: string
  signal: AbortSignal
  /** The existing Engine must durably admit the stable operation identity,
   * reconcile a running receipt, then persist the terminal node projection. */
  executeNode: (node: WorkflowNode, signal: AbortSignal) => Promise<void>
  skipNode: (node: WorkflowNode, reason: string) => Promise<void>
  resolveOutput: WorkflowOutputResolver
}
export interface LangGraphWorkflowResult { status: 'completed' | 'paused'; reason?: string }

interface Branch { name: string; nodes: WorkflowNode[]; needs: string[] }

/** Contract maximal linear branches at compile time, not at dispatch time.
 * Every node/edge still executes inside LangGraph. A worker and its dependent
 * check share one child graph and therefore advance before a slow sibling's
 * superstep completes. Cross-branch joins retain LangGraph's AND barriers. */
function branches(nodes: WorkflowNode[]): Branch[] {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const children = new Map(nodes.map(node => [node.id, [] as string[]]))
  for (const node of nodes) for (const id of node.needs ?? []) children.get(id)!.push(node.id)
  const result: Branch[] = [], assigned = new Map<string, string>()
  for (const head of nodes) {
    const needs = head.needs ?? []
    if (needs.length === 1 && children.get(needs[0])!.length === 1) continue
    const branch: Branch = { name: `branch_${key(head.id)}`, nodes: [], needs: [] }
    let node: WorkflowNode | undefined = head
    while (node) {
      branch.nodes.push(node); assigned.set(node.id, branch.name)
      const next: string[] = children.get(node.id)!
      node = next.length === 1 && (byId.get(next[0])!.needs ?? []).length === 1 ? byId.get(next[0]) : undefined
    }
    result.push(branch)
  }
  for (const branch of result) branch.needs = [...new Set((branch.nodes[0].needs ?? []).map(id => assigned.get(id)!))]
  if (assigned.size !== nodes.length) throw new Error('Workflow graph could not be compiled into branches')
  return result
}

function interruptions(snapshot: StateSnapshot): Array<{ id?: string; value?: unknown }> {
  return snapshot.tasks.flatMap(task => [
    ...task.interrupts,
    ...(task.state && 'tasks' in task.state ? interruptions(task.state as StateSnapshot) : []),
  ])
}

/** Agent-external graph host. It neither runs an Agent/provider loop nor grants
 * access to tools. A caller supplies the existing permission/transaction owner. */
export class LangGraphWorkflowHost {
  constructor(private readonly store: ExecutionRunStore) {}

  async run(options: LangGraphWorkflowRun): Promise<LangGraphWorkflowResult> {
    const { workflow } = options
    const definition = validateWorkflowDefinition(workflow.definition, 'execution', workflow.replacements), revision = workflow.revision
    if (definition.schemaVersion !== 2 || definition.nodes.some(node => node.kind === 'agent'))
      throw new Error('LangGraph host requires schemaVersion 2; legacy agent phases retain their original scheduler')
    if (workflow.runtime && (workflow.runtime.kind !== 'langgraph' || workflow.runtime.ownerRunId !== options.checkpointOwnerRunId
      || workflow.runtime.threadId !== options.threadId)) throw new Error('Workflow checkpoint owner does not match the persisted runtime identity')
    if (options.signal.aborted) return { status: 'paused', reason: 'Workflow execution cancelled before dispatch' }
    const saver = new RunStoreCheckpointSaver(this.store, options.checkpointOwnerRunId, options.threadId, revision)
    await saver.bindDefinition(key(JSON.stringify(workflow.replacements ? { definition, replacements: workflow.replacements } : definition)))
    const controller = new AbortController()
    const cancel = () => controller.abort(options.signal.reason)
    options.signal.addEventListener('abort', cancel, { once: true })
    if (options.signal.aborted) cancel()
    const active = new Set<Promise<void>>()
    const guard = () => {
      controller.signal.throwIfAborted()
      if (workflow.revision !== revision) throw new Error('Workflow revision changed during execution')
    }
    const fact = (id: string, route: Route, reason?: string): FactUpdate => ({ facts: { [id]: { route, ...(reason ? { reason } : {}) } } })
    const admitted = async (work: () => Promise<void>) => {
      guard()
      const promise = work()
      active.add(promise)
      try { await promise } finally { active.delete(promise) }
    }
    const settled = (id: string) => workflowNodeComplete(workflow, id)
    const historical = (id: string) => Object.hasOwn(workflow.replacements ?? {}, id)
    const root = builder()
    const compiledBranches = branches(definition.nodes)
    for (const branch of compiledBranches) {
      const graph = builder()
      for (let index = 0; index < branch.nodes.length; index++) {
        const node = branch.nodes[index], id = key(node.id)
        const names = { gate: `gate_${id}`, execute: `execute_${id}`, skip: `skip_${id}`, done: `done_${id}`, hold: `hold_${id}` }
        graph.addNode(names.gate, () => {
          guard()
          const current = workflow.nodes[node.id]
          if (historical(node.id) || settled(node.id)) return fact(node.id, 'done')
          if (current.status === 'failed' || current.status === 'skipped') return fact(node.id, 'hold', current.error ?? `Node ${node.id} failed`)
          const unresolved = (node.needs ?? []).find(dependency => !settled(dependency))
          if (unresolved) return fact(node.id, 'hold', `Dependency ${unresolved} has no settled receipt`)
          const reason = workflowNodeSkipReason(node, workflow, options.resolveOutput)
          return fact(node.id, reason ? 'skip' : 'execute', reason)
        })
        graph.addNode(names.execute, async () => {
          guard()
          // A crash can occur after the original receipt committed but before
          // this node's graph checkpoint. Never repeat that acknowledged effect.
          const before = workflow.nodes[node.id]
          if (historical(node.id) || settled(node.id)) return fact(node.id, 'done')
          if (before.status === 'failed' || before.status === 'skipped') return fact(node.id, 'hold', before.error)
          try { await admitted(() => options.executeNode(node, controller.signal)) }
          catch (cause) {
            if (controller.signal.aborted) throw cause
            return fact(node.id, 'hold', message(cause))
          }
          guard()
          const current = workflow.nodes[node.id]
          return settled(node.id) ? fact(node.id, 'done')
            : fact(node.id, 'hold', current.error ?? current.reason ?? `Node ${node.id} awaits its original receipt; it was not replayed`)
        })
        graph.addNode(names.skip, async state => {
          guard()
          if (!settled(node.id)) await admitted(() => options.skipNode(node, state.facts[node.id].reason ?? 'Workflow condition is not satisfied'))
          return settled(node.id) ? fact(node.id, 'done') : fact(node.id, 'hold', 'Skipped node has no durable projection')
        })
        graph.addNode(names.hold, state => {
          guard()
          // Resuming this separate node consumes exactly one interrupt, then
          // LangGraph returns through gate/execute to reconcile the original
          // operation. If it remains unknown, the next hold pauses again.
          interrupt({ nodeId: node.id, reason: state.facts[node.id]?.reason ?? 'Workflow receipt is unresolved' })
          return {}
        })
        graph.addNode(names.done, () => { guard(); return {} })
        graph.addConditionalEdges(names.gate, state => state.facts[node.id].route, names)
        graph.addConditionalEdges(names.execute, state => state.facts[node.id].route, { done: names.done, hold: names.hold })
        graph.addConditionalEdges(names.skip, state => state.facts[node.id].route, { done: names.done, hold: names.hold })
        graph.addEdge(names.hold, names.gate)
        graph.addEdge(index === 0 ? START : `done_${key(branch.nodes[index - 1].id)}`, names.gate)
        if (index === branch.nodes.length - 1) graph.addEdge(names.done, END)
      }
      root.addNode(branch.name, graph.compile())
    }
    for (const branch of compiledBranches) {
      if (branch.needs.length) root.addEdge(branch.needs, branch.name)
      else root.addEdge(START, branch.name)
      if (!compiledBranches.some(other => other.needs.includes(branch.name))) root.addEdge(branch.name, END)
    }
    const graph = root.compile({ checkpointer: saver })
    const config = { configurable: { thread_id: options.threadId }, signal: controller.signal, durability: 'sync' as const,
      recursionLimit: definition.nodes.length * 8 + 32 }
    try {
      const previous = await saver.getTuple(config)
      let input: null | FactUpdate | Command = previous ? null : { facts: {} }
      if (previous) {
        const paused = interruptions(await graph.getState(config, { subgraphs: true }))
        if (paused.length) input = new Command({ resume: paused.every(value => value.id)
          ? Object.fromEntries(paused.map(value => [value.id!, true])) : true })
      }
      await graph.invoke(input, config)
      if (definition.nodes.every(node => settled(node.id))) return { status: 'completed' }
      const paused = interruptions(await graph.getState(config, { subgraphs: true }))
      const cause = paused.map(value => value.value).find((value): value is { reason: string } => !!value && typeof value === 'object' && typeof (value as { reason?: unknown }).reason === 'string')
      return { status: 'paused', reason: cause?.reason ?? 'Workflow awaits a settled receipt or an explicit revision' }
    } catch (cause) {
      controller.abort(cause)
      if (options.signal.aborted) return { status: 'paused', reason: 'Workflow execution cancelled; existing operation identities are retained' }
      throw cause
    } finally {
      options.signal.removeEventListener('abort', cancel)
      // LangGraph can surface cancellation before an async host callback
      // settles. Do not hand the record owner back while an admitted writer is
      // still finishing its original result.
      await Promise.allSettled([...active])
    }
  }
}
