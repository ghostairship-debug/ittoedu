import { createHash } from 'node:crypto'
import {
  Annotation, Command, END, START, StateGraph, interrupt, isInterrupted, task,
  type LangGraphRunnableConfig, type StateSnapshot, type StreamMode, type WorkflowDurability,
} from './langGraphRuntime'
import type { BrainTurnEvent } from './executors/types'
import type { WorkflowNode, WorkflowState } from '../../../shared/workbench/workflow'
import type { ExecutionRunStore } from './ExecutionRunStore'
import { RunStoreCheckpointSaver } from './RunStoreCheckpointSaver'
import { validateWorkflowDefinition, workflowNodeComplete, workflowNodeSkipReason, type WorkflowOutputResolver } from './workflowGraph'

const key = (id: string) => createHash('sha256').update(id).digest('hex')
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)

export interface WorkflowRuntimeStreamEvent {
  nodeId: string
  phase: 'start' | 'finish' | 'interrupt' | 'brain'
  namespace: string[]
  brain?: BrainTurnEvent
  itemId?: string
  round?: number
  receiptId?: string
}
interface RuntimeOptions {
  checkpointOwnerRunId: string
  threadId: string
  signal: AbortSignal
  durability?: WorkflowDurability
  onStreamEvent?: (event: WorkflowRuntimeStreamEvent) => void
}
export interface LangGraphWorkflowRun extends RuntimeOptions {
  workflow: WorkflowState
  allowHostNodes?: boolean
  /** Pending nodes admit a stable operation identity. For a running node the
   * owner must only reconcile that identity with its original durable receipt. */
  executeNode: (node: WorkflowNode, signal: AbortSignal) => Promise<void>
  skipNode: (node: WorkflowNode, reason: string) => Promise<void>
  resolveOutput: WorkflowOutputResolver
}
export interface LangGraphWorkflowResult { status: 'completed' | 'paused'; reason?: string }

type EventData = Omit<WorkflowRuntimeStreamEvent, 'namespace'>
function emit(config: LangGraphRunnableConfig, event: EventData) {
  config.writer?.(event)
}
type Pause = { nodeId: string; reason: string; round?: number; receiptId?: string; itemId?: string }
function interruptions(snapshot: StateSnapshot): Array<{ id?: string; value?: unknown }> {
  return snapshot.tasks.flatMap(task => [
    ...task.interrupts,
    ...(task.state && 'tasks' in task.state ? interruptions(task.state as StateSnapshot) : []),
  ])
}
function paused(reason: string): LangGraphWorkflowResult { return { status: 'paused', reason } }
function resumeCommand(pending: ReturnType<typeof interruptions>, answer: string | boolean) {
  return new Command({ resume: pending.every(value => value.id)
    ? Object.fromEntries(pending.map(value => [value.id!, answer])) : answer })
}

interface Runtime {
  saver: RunStoreCheckpointSaver
  config: {
    configurable: { thread_id: string }
    streamMode: ['updates', 'custom']
    subgraphs: true
    durability: WorkflowDurability
    signal: AbortSignal
    recursionLimit: number
  }
  admit<T>(work: () => Promise<T>): Promise<T>
  drain(stream: AsyncIterable<[string[], StreamMode, unknown]>): Promise<Pause | undefined>
}

/** The main process owns the iterator for its full lifetime. Subscribers can
 * disappear without cancelling an admitted action or the graph. */
async function withRuntime(store: ExecutionRunStore, options: RuntimeOptions, revision: number, digest: string,
  recursionLimit: number, run: (runtime: Runtime) => Promise<LangGraphWorkflowResult>): Promise<LangGraphWorkflowResult> {
  const { threadId, checkpointOwnerRunId, durability = 'async' } = options
  const saver = new RunStoreCheckpointSaver(store, checkpointOwnerRunId, threadId, revision, durability)
  const controller = new AbortController(), { signal } = controller
  const cancel = () => controller.abort(options.signal.reason)
  const active = new Set<Promise<unknown>>()
  async function admit<T>(work: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    const promise = work()
    active.add(promise)
    try { return await promise } finally { active.delete(promise) }
  }
  async function drain(stream: AsyncIterable<[string[], StreamMode, unknown]>) {
    let hold: Pause | undefined
    const reported = new Set<string>()
    const notify = (event: WorkflowRuntimeStreamEvent) => {
      try {
        const result: unknown = options.onStreamEvent?.(event)
        if (result instanceof Promise) void result.catch(() => undefined)
      } catch { /* A detached subscriber cannot terminate graph execution. */ }
    }
    for await (const [namespace, mode, data] of stream) {
      if (mode === 'updates' && isInterrupted<Pause>(data)) {
        for (const { id, value } of data.__interrupt__) {
          // Child and parent streams report the same interrupt as it bubbles.
          if (!value || (id && reported.has(id))) continue
          if (id) reported.add(id)
          hold ??= value
          // A replayed interrupt call can consume an answer immediately. Only
          // a native interrupt update means that execution actually paused.
          const { nodeId, round, receiptId, itemId } = value
          notify({ nodeId, phase: 'interrupt', namespace, round, receiptId, itemId })
        }
      }
      if (mode === 'custom' && options.onStreamEvent) notify({ ...data as EventData, namespace })
    }
    signal.throwIfAborted()
    return hold
  }
  options.signal.addEventListener('abort', cancel, { once: true })
  try {
    if (options.signal.aborted) return paused('Workflow execution cancelled before dispatch')
    await saver.bindDefinition(digest)
    const config: Runtime['config'] = { configurable: { thread_id: threadId }, signal, durability,
      streamMode: ['updates', 'custom'], subgraphs: true, recursionLimit }
    return await run({ saver, config, admit, drain })
  } catch (cause) {
    controller.abort(cause)
    if (options.signal.aborted) return paused('Workflow execution cancelled; existing operation identities are retained')
    throw cause
  } finally {
    options.signal.removeEventListener('abort', cancel)
    await Promise.allSettled([...active])
    await saver.flush()
  }
}

// Business status and outputs live exclusively in the original run. The graph
// needs only a small input channel and its native scheduling checkpoints.
const Dag = Annotation.Root({ revision: Annotation<number>({ reducer: (_, next) => next }) })
const dag = () => new StateGraph<typeof Dag.spec, typeof Dag.State, typeof Dag.Update, string>(Dag)

// A collapsed unit keeps its entry ID at this level. Only compilation uses
// these edges; business nodes still receive their original WorkflowNode.
type Unit = { id: string; name: string; needs: string[] } & ({ node: WorkflowNode } | { children: Unit[] })
const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0

function nextRegion(units: Unit[]) {
  const outgoing = new Map(units.map(unit => [unit.id, [] as Unit[]]))
  for (const unit of units) for (const id of unit.needs) outgoing.get(id)!.push(unit)

  // Take a maximal chain in one pass to avoid one namespace per link.
  for (const head of units) {
    if (head.needs.length === 1 && outgoing.get(head.needs[0])!.length === 1) continue
    const chain = [head]
    while (chain.length < units.length - 1) {
      const next = outgoing.get(chain.at(-1)!.id)!
      if (next.length !== 1 || next[0].needs.length !== 1) break
      chain.push(next[0])
    }
    if (chain.length > 1) return { members: chain, linear: true }
  }

  let smallest: Unit[] | undefined, shared: Unit[] | undefined
  for (const entry of units) {
    // Grow the single-entry prefix in stable topological order. Never admit
    // a successor with an outside input. END counts as a distinct exit.
    const members: Unit[] = [], inside = new Set<string>(), frontier = new Set<Unit>()
    let reachesEnd = false, current: Unit | undefined = entry
    while (current) {
      members.push(current)
      inside.add(current.id)
      frontier.delete(current)
      const children = outgoing.get(current.id)!
      if (!children.length) reachesEnd = true
      for (const child of children) frontier.add(child)
      current = units.find(unit => frontier.has(unit) && unit.needs.every(id => inside.has(id)))

      // With one admissible exit t, every path from s passes through t.
      // The prefix plus t is exactly descendants(s) intersect ancestors(t).
      if (!reachesEnd && frontier.size === 1 && current && members.length + 1 < units.length) {
        if (!smallest || members.length + 1 < smallest.length) smallest = [...members, current]
        break
      }
    }
    // The maximal prefix stops at a shared join with outside inputs, or
    // consists entirely of paths to END. A mix would delay unrelated work.
    if (!current && members.length > 1 && members.length < units.length
      && frontier.size + Number(reachesEnd) === 1 && (!shared || members.length > shared.length)) shared = members
  }
  const members = smallest ?? shared
  return members && { members, linear: false }
}

function contract(units: Unit[]): Unit[] {
  while (units.length > 2) {
    const region = nextRegion(units)
    if (!region) break
    const [entry, ...rest] = region.members
    const inside = new Set(region.members.map(unit => unit.id))
    const children = [{ ...entry, needs: [] }, ...rest]
    const name = 'region_' + key(JSON.stringify(children.map(unit => [unit.name, unit.needs])))
    const merged: Unit = { id: entry.id, name, needs: entry.needs,
      children: region.linear ? children : contract(children.sort(byId)) }
    // Multiple internal terminals supplying one outside join become one
    // source. The native child completes only after all its terminals finish.
    units = units.filter(unit => !inside.has(unit.id) || unit === entry).map(unit => {
      if (unit === entry) return merged
      if (!unit.needs.some(id => inside.has(id))) return unit
      return { ...unit, needs: [...new Set(unit.needs.map(id => inside.has(id) ? entry.id : id))].sort() }
    })
  }
  return units
}

export class LangGraphWorkflowHost {
  constructor(private readonly store: ExecutionRunStore) {}

  async run(options: LangGraphWorkflowRun): Promise<LangGraphWorkflowResult> {
    const { workflow } = options, { revision, replacements } = workflow
    if (workflow.status === 'exited' || workflow.status === 'paused' && !Object.values(workflow.nodes).some(node => node.status === 'running')) return paused('Workflow is not active')
    const definition = validateWorkflowDefinition(workflow.definition, 'execution', replacements, options)
    if (workflow.runtime && (workflow.runtime.kind !== 'langgraph' || workflow.runtime.ownerRunId !== options.checkpointOwnerRunId
      || workflow.runtime.threadId !== options.threadId)) throw new Error('Workflow checkpoint owner does not match the persisted runtime identity')
    const nodes = [...definition.nodes].sort(byId)
    const ordered = { ...definition, nodes: nodes.map(node => node.needs ? { ...node, needs: [...node.needs].sort() } : node) }
    const digest = key(JSON.stringify(replacements ? { definition: ordered,
      replacements: Object.fromEntries(Object.keys(replacements).sort().map(id => [id, replacements[id]])) } : ordered))
    return withRuntime(this.store, options, revision, digest, definition.nodes.length * 2 + 16, async ({ saver, config, admit, drain }) => {
      const guard = () => {
        config.signal.throwIfAborted()
        if (workflow.revision !== revision) throw new Error('Workflow revision changed during execution')
      }
      const settled = (id: string) => workflowNodeComplete(workflow, id)
      const execute = (node: WorkflowNode) => async (_state: typeof Dag.State, context: LangGraphRunnableConfig) => {
        guard()
        const nodeId = node.id
        emit(context, { nodeId, phase: 'start' })
        if (!Object.hasOwn(replacements ?? {}, nodeId) && !settled(nodeId)) {
          const current = workflow.nodes[nodeId]
          const missing = node.needs?.find(id => !settled(id))
          let reason: string | undefined
          if (current.status === 'failed' || current.status === 'skipped') reason = current.error ?? `Node ${nodeId} failed`
          else if (missing) reason = `Dependency ${missing} has no settled receipt`
          else {
            try {
              const skip = current.status === 'pending' && workflowNodeSkipReason(node, workflow, options.resolveOutput)
              if (skip) await admit(() => options.skipNode(node, skip))
              else await admit(() => options.executeNode(node, config.signal))
            } catch (cause) {
              guard()
              reason = message(cause)
            }
          }
          guard()
          if (settled(nodeId) && node.kind === 'tool' && ['file.save', 'project.save', 'artifact.save', 'document.export',
            'workflow.review-gate'].includes(node.call.name)) await saver.flush()
          if (reason !== undefined || !settled(nodeId)) {
            const after = workflow.nodes[nodeId]
            reason ??= after.error ?? after.reason ?? `Node ${nodeId} awaits its original receipt; it was not replayed`
            // A resumed node restarts above, reconciling the receipt once. Consume
            // earlier answers without re-admitting work while it is still unknown.
            do { interrupt({ nodeId, reason }) } while (!settled(nodeId))
          }
        }
        emit(context, { nodeId, phase: 'finish' })
        return { revision }
      }

      function build(units: Unit[]): ReturnType<typeof dag> {
        const graph = dag()
        const names = new Map(units.map(unit => [unit.id, unit.name]))
        for (const unit of units) {
          if ('node' in unit) graph.addNode(unit.name, execute(unit.node))
          else graph.addNode(unit.name, build(unit.children).compile())
        }
        // Static edges are the sole scheduling source, including when the
        // same node feeds both a fork and a multi-source AND barrier.
        const sources = new Set(units.flatMap(unit => unit.needs))
        for (const unit of units) {
          const needs = unit.needs.map(id => names.get(id)!)
          if (!needs.length) graph.addEdge(START, unit.name)
          else graph.addEdge(needs.length === 1 ? needs[0] : needs, unit.name)
          if (!sources.has(unit.id)) graph.addEdge(unit.name, END)
        }
        return graph
      }
      const units = contract(nodes.map(node => ({ id: node.id, name: 'node_' + key(node.id),
        needs: [...(node.needs ?? [])].sort(), node })))
      const graph = build(units).compile({ checkpointer: saver })
      const previous = await saver.getTuple(config)
      const pending = previous ? interruptions(await graph.getState(config, { subgraphs: true })) : []
      const input = pending.length ? resumeCommand(pending, true) : previous ? null : { revision }
      const hold = await drain(await graph.stream(input, config))
      if (hold) return paused(hold.reason)
      return definition.nodes.every(node => settled(node.id)) ? { status: 'completed' }
        : paused('Workflow awaits a settled receipt or an explicit revision')
    })
  }
}

export type SessionDecision = { receiptId?: string } & (
  | { route: 'session' } // Return control to the main session after a batch.
  | { route: 'reply-end' | 'workflow' | 'creation' | 'local-explore' | 'open-agent' | 'acp-session' }
  | { route: 'mechanical'; operationId: string }
)
export type CreationCheck =
  | { status: 'conflict' | 'expand-read'; receiptId: string }
  | { status: 'done' | 'confirm'; receiptId: string; operationId?: string }
type MechanicalReceipt = { status: 'not-started' | 'unknown' } | { status: 'returned'; receiptId: string }

/** Bind callbacks to the existing run owner. IDs refer to its durable receipts,
 * inputs and history. Callbacks reconcile previously admitted IDs on cold entry. */
export interface UnifiedSessionRun extends RuntimeOptions {
  revision?: number
  /** A known mechanical entry bypasses the model entirely. */
  entry?: { route: 'mechanical'; operationId: string } | { route: 'creation'; receiptId: string } | { route: 'workflow' | 'acp-session' }
  workflow?: (signal: AbortSignal) => Promise<SessionDecision>
  localExplore?: (signal: AbortSignal) => Promise<SessionDecision>
  /** The committing node chooses whether further coordination is needed. */
  afterMechanical?: () => SessionDecision
  afterCreation?: () => SessionDecision
  session?: (signal: AbortSignal) => Promise<SessionDecision>
  resume?: boolean | string
  creation?: {
    maxConflictRounds?: number
    author: (round: number, previousReceiptId: string | undefined, signal: AbortSignal) =>
      Promise<{ receiptId: string; expandRead?: boolean }>
    applyAndCheck: (authorReceiptId: string, round: number, signal: AbortSignal) => Promise<CreationCheck>
  }
  mechanical?: {
    /** Only a proven absence permits execution. Any admitted action without a
     * terminal receipt remains unknown, even across a process restart. */
    lookup: (operationId: string, signal: AbortSignal) => Promise<MechanicalReceipt>
    execute: (operationId: string, signal: AbortSignal) => Promise<string>
  }
  openAgent?: (signal: AbortSignal) => Promise<string | SessionDecision>
  acpSession?: (signal: AbortSignal) => Promise<string>
}

const Session = Annotation.Root({
  round: Annotation<number>(),
  receiptId: Annotation<string>(),
  operationId: Annotation<string>(),
})
type SessionState = typeof Session.State
const Creation = Annotation.Root({
  round: Annotation<number>(),
  receiptId: Annotation<string>(),
  expandRead: Annotation<boolean>(),
  conflictRounds: Annotation<number>(),
})

function required<T>(binding: T | undefined, name: string): T {
  if (binding === undefined) throw new Error(`Missing session binding: ${name}`)
  return binding
}
function reference(value: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Expected a workflow reference ID')
  return value
}

function creationGraph(options: UnifiedSessionRun, { config, admit, saver }: Runtime, maxConflictRounds: number) {
  const signal = config.signal
  // Resuming a human interrupt restarts host_apply_and_check. The native task
  // retains just its scheduling outcome, never the applied draft or tool body.
  const check = task('apply_and_check', async (receiptId: string, round: number): Promise<CreationCheck> => {
    const host = required(options.creation, 'creation')
    const result = await admit(() => host.applyAndCheck(receiptId, round, signal))
    return { status: result.status, receiptId: reference(result.receiptId),
      ...('operationId' in result && result.operationId ? { operationId: reference(result.operationId) } : {}) }
  })
  return new StateGraph(Creation)
    .addNode('author', async (state: typeof Creation.State, context) => {
      const host = required(options.creation, 'creation'), round = state.round + 1
      emit(context, { nodeId: 'author', phase: 'start', round })
      const result = await admit(() => host.author(round, state.receiptId, signal))
      const receiptId = reference(result.receiptId)
      emit(context, { nodeId: 'author', phase: 'finish', round, receiptId })
      return { round, receiptId, expandRead: result.expandRead === true }
    })
    .addNode('host_apply_and_check', async (state: typeof Creation.State, context) => {
      const nodeId = 'host_apply_and_check', { round } = state
      emit(context, { nodeId, phase: 'start', round })
      const result = state.expandRead ? { status: 'expand-read' as const, receiptId: state.receiptId }
        : await check(state.receiptId, round)
      const { receiptId } = result
      if (result.status === 'conflict' || result.status === 'expand-read') {
        const conflictRounds = result.status === 'conflict' ? (state.conflictRounds ?? 0) + 1 : 0
        if (conflictRounds >= maxConflictRounds) {
          interrupt({ nodeId, reason: 'Creation conflict limit reached', round, receiptId })
          // Acknowledging exhaustion ends this attempt without delivery.
          return new Command({ graph: Command.PARENT, goto: END, update: { round, receiptId } })
        }
        emit(context, { nodeId, phase: 'finish', round, receiptId })
        return new Command({ goto: 'author', update: { receiptId, conflictRounds } })
      }
      const confirm = result.status === 'confirm'
      const approved = !confirm || interrupt({ nodeId, reason: 'Creation requires confirmation', round, receiptId }) === true
      const operationId = approved && 'operationId' in result ? result.operationId : undefined
      emit(context, { nodeId, phase: 'finish', round, receiptId })
      await saver.flush()
      const next = operationId ? { route: 'mechanical' as const, operationId } : approved ? options.afterCreation?.() : undefined
      const { update, goto } = route(next ?? { route: 'reply-end' })
      return new Command({ graph: Command.PARENT, goto, update: { round, receiptId, ...update } })
    }, { ends: ['author', END] })
    .addConditionalEdges(START, state => options.entry?.route === 'creation' && state.receiptId === options.entry.receiptId
      ? 'host_apply_and_check' : 'author', ['author', 'host_apply_and_check'])
    .addEdge('author', 'host_apply_and_check')
    .compile()
}

const destinations = {
  'reply-end': END, creation: 'creation_subgraph', workflow: 'workflow', mechanical: 'mechanical',
  'local-explore': 'local_explore', 'open-agent': 'open_agent', 'acp-session': 'acp_session',
}
function route(decision: SessionDecision) {
  const update = {
    ...(decision.receiptId && { receiptId: reference(decision.receiptId) }),
    ...(decision.route === 'mechanical' && { operationId: reference(decision.operationId) }),
    ...(decision.route === 'creation' && { round: 0 }),
  }
  return { update, goto: decision.route === 'session' ? 'session' : destinations[decision.route] }
}

/** One parent graph per run/revision. The ordinary reply path has exactly one
 * business node. No transcript, model response or file enters graph state. */
export class UnifiedSessionRuntime {
  constructor(private readonly store: ExecutionRunStore) {}

  async run(options: UnifiedSessionRun): Promise<LangGraphWorkflowResult> {
    const maxConflictRounds = options.creation?.maxConflictRounds ?? 3
    if (!Number.isSafeInteger(maxConflictRounds) || maxConflictRounds < 1) throw new Error('Invalid creation conflict limit')
    const initial = { round: 0, ...(options.entry?.route === 'mechanical' ? { operationId: reference(options.entry.operationId) }
      : options.entry?.route === 'creation' ? { receiptId: reference(options.entry.receiptId) } : {}) }
    const digest = key(JSON.stringify({ graph: 'unified-session', entry: options.entry?.route, initial, maxConflictRounds }))
    return withRuntime(this.store, options, options.revision ?? 1, digest, Math.max(1024, 2 * maxConflictRounds + 8), async runtime => {
      const { saver, admit, config, drain } = runtime, { signal } = config
      const parent = new StateGraph<typeof Session.spec, SessionState, typeof Session.Update, string>(Session)
      const ends = ['session', ...Object.values(destinations)]
      for (const [nodeId, callback] of [['session', options.session], ['local_explore', options.localExplore],
        ['workflow', options.workflow], ['open_agent', options.openAgent], ['acp_session', options.acpSession]] as const) {
        parent.addNode(nodeId, async (_state, context) => {
          emit(context, { nodeId, phase: 'start' })
          const result = await admit(() => required(callback, nodeId)(signal))
          const decision: SessionDecision = typeof result === 'string'
            ? { route: 'reply-end', receiptId: reference(result) } : result
          emit(context, { nodeId, phase: 'finish', ...(decision.receiptId && { receiptId: decision.receiptId }) })
          return new Command(route(decision))
        }, { ends })
      }
      parent.addNode('creation_subgraph', creationGraph(options, runtime, maxConflictRounds), { ends })

      const action = task('mechanical_action', async (id: string) =>
        reference(await admit(() => required(options.mechanical, 'mechanical').execute(id, signal))))
      parent.addNode('mechanical', async ({ operationId }: SessionState, context) => {
        const host = required(options.mechanical, 'mechanical'), nodeId = 'mechanical'
        emit(context, { nodeId, phase: 'start', itemId: operationId })
        const prior = await admit(() => host.lookup(operationId, signal))
        if (prior.status !== 'returned' && prior.status !== 'not-started') {
          interrupt({ nodeId, reason: 'Awaiting original mechanical receipt', itemId: operationId })
          return new Command({ goto: nodeId })
        }
        const receiptId = prior.status === 'returned' ? reference(prior.receiptId) : await action(operationId)
        emit(context, { nodeId, phase: 'finish', itemId: operationId, receiptId })
        await saver.flush()
        return new Command(route({ ...options.afterMechanical?.() ?? { route: 'reply-end' }, receiptId }))
      }, { ends })
      parent.addConditionalEdges(START, () => options.entry ? destinations[options.entry.route] : 'session',
        ['session', 'creation_subgraph', 'mechanical', 'workflow', 'acp_session'])
      const graph = parent.compile({ checkpointer: saver })
      const previous = await saver.getTuple(config)
      const pending = previous ? interruptions(await graph.getState(config, { subgraphs: true })) : []
      if (pending.length && options.resume === undefined) return paused((pending[0].value as Pause).reason)
      const input = pending.length ? resumeCommand(pending, options.resume!) : previous ? null : initial
      const hold = await drain(await graph.stream(input, config))
      return hold ? paused(hold.reason) : { status: 'completed' }
    })
  }
}
