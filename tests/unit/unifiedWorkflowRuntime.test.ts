// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { emptyCheckpoint } from '@langchain/langgraph'
import { afterEach, expect, it, vi } from 'vitest'
import { workflowInputSchema } from '../../src/core/tools/WorkflowTools'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import {
  LangGraphWorkflowHost, UnifiedSessionRuntime,
  type LangGraphWorkflowRun, type UnifiedSessionRun, type WorkflowRuntimeStreamEvent,
} from '../../src/main/workbench/execution/LangGraphWorkflowHost'
import { RunStoreCheckpointSaver } from '../../src/main/workbench/execution/RunStoreCheckpointSaver'
import { createWorkflow, parseWorkflowControl, validateWorkflowDefinition } from '../../src/main/workbench/execution/workflowGraph'
import { hostTool, langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'

const directories: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})
async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'unified-workflow-'))
  directories.push(directory)
  const store = new ExecutionRunStore(directory), controller = new AbortController()
  const events: WorkflowRuntimeStreamEvent[] = []
  const options = {
    checkpointOwnerRunId: 'owner', threadId: 'session', signal: controller.signal,
    onStreamEvent: (event: WorkflowRuntimeStreamEvent) => { events.push(event) },
  }
  const config = { configurable: { thread_id: options.threadId } }
  const cold = () => new ExecutionRunStore(directory)
  const saver = () => new RunStoreCheckpointSaver(cold(), options.checkpointOwnerRunId, options.threadId, 1)
  const runtime = new UnifiedSessionRuntime(store)
  return { directory, store, cold, saver, options, config, controller, events, runtime }
}
function gate() {
  let release!: () => void
  const promise = new Promise<void>(resolve => { release = resolve })
  return { release, promise }
}

it.each(['exit', 'async'] as const)('runs a direct reply in one node and one publication (%s)', async durability => {
  const { store, options, runtime, saver, config, events } = await fixture()
  const writes = vi.spyOn(store, 'updateWorkflowCheckpoints')
  const session = vi.fn(async () => ({ route: 'reply-end' as const, receiptId: 'reply:1', body: 'private model history' }))
  const result = await runtime.run({ ...options, session, durability })
  expect(result).toEqual({ status: 'completed' })
  expect(session).toHaveBeenCalledOnce()
  expect(events.map(e => [e.nodeId, e.phase])).toEqual([['session', 'start'], ['session', 'finish']])
  expect(writes).toHaveBeenCalledOnce()
  const last = await saver().getTuple(config)
  // Measure scheduler work in supersteps, independent of fsync speed on CI.
  expect(last?.metadata?.step).toBe(1)
  expect(last?.checkpoint.channel_values).toMatchObject({ receiptId: 'reply:1' })
  expect(JSON.stringify(last?.checkpoint)).not.toContain('private model history')
})

it('returns from the creation child via Command.PARENT after a cold confirmation without reapplying', async () => {
  const { options, runtime, cold, events, store } = await fixture()
  const writes = vi.spyOn(store, 'updateWorkflowCheckpoints')
  const rounds: Array<[number, string | undefined]> = [], checks: string[] = [], effects: string[] = []
  const run: UnifiedSessionRun = {
    ...options, session: async () => ({ route: 'creation', receiptId: 'brief' }),
    creation: {
      maxConflictRounds: 3,
      author: async (round, previous) => {
        rounds.push([round, previous])
        return { receiptId: 'author:' + round, expandRead: round === 1 }
      },
      applyAndCheck: async (id, round) => {
        checks.push(id)
        return round === 2 ? { status: 'conflict', receiptId: 'conflict' }
          : { status: 'confirm', receiptId: 'candidate', operationId: 'deliver:1' }
      },
    },
    mechanical: {
      lookup: async () => ({ status: 'not-started' }),
      execute: async id => { effects.push(id); return 'saved' },
    },
  }
  expect(await runtime.run(run)).toMatchObject({ status: 'paused', reason: 'Creation requires confirmation' })
  expect(writes).toHaveBeenCalledOnce()
  expect(effects).toEqual([])
  const restart = new UnifiedSessionRuntime(cold())
  expect(await restart.run({ ...run, resume: true })).toEqual({ status: 'completed' })
  expect(rounds).toEqual([[1, 'brief'], [2, 'author:1'], [3, 'conflict']])
  expect(checks).toEqual(['author:2', 'author:3'])
  expect(effects).toEqual(['deliver:1'])
  const starts = events.filter(e => e.phase === 'start')
  expect(starts.map(e => e.nodeId)).toEqual(['session', 'author', 'host_apply_and_check', 'author', 'host_apply_and_check',
    'author', 'host_apply_and_check', 'host_apply_and_check', 'mechanical'])
  expect(starts.filter(e => e.nodeId === 'author').map(e => e.round)).toEqual([1, 2, 3])
  expect(starts[1].namespace[0]).toContain('creation_subgraph')
  expect(events.filter(e => e.phase === 'interrupt')).toMatchObject([
    { receiptId: 'candidate', namespace: starts[1].namespace },
  ])
  expect(events.at(-1)).toMatchObject({ nodeId: 'mechanical', phase: 'finish', receiptId: 'saved', namespace: [] })
})

it('begins at the confirmed handoff and routes a conflict back to the same author', async () => {
  const { options, runtime, events } = await fixture()
  const receipts: string[] = []
  const author = vi.fn(async () => ({ receiptId: 'corrected' }))
  const session = vi.fn(async () => ({ route: 'reply-end' as const }))
  await runtime.run({ ...options, entry: { route: 'creation', receiptId: 'persisted' }, session,
    creation: { author, applyAndCheck: async id => {
      receipts.push(id)
      return { status: id === 'persisted' ? 'conflict' : 'done', receiptId: id }
    } }, afterCreation: () => ({ route: 'reply-end' }) })
  expect(session).not.toHaveBeenCalled()
  expect(receipts).toEqual(['persisted', 'corrected'])
  expect(author).toHaveBeenCalledOnce()
  expect(events.filter(e => e.phase === 'start').map(e => e.nodeId)).toEqual(['host_apply_and_check', 'author', 'host_apply_and_check'])
})

it.each([undefined, 2])('interrupts at the consecutive conflict limit (%s) and exits on acknowledgement', async maxConflictRounds => {
  const { runtime, options, cold, events } = await fixture()
  const limit = maxConflictRounds ?? 3
  const check = vi.fn(async (receiptId: string) => ({ status: 'conflict' as const, receiptId }))
  const afterCreation = vi.fn(() => ({ route: 'reply-end' as const }))
  const run: UnifiedSessionRun = { ...options, session: async () => ({ route: 'creation' }), afterCreation,
    creation: { maxConflictRounds, author: async round => ({ receiptId: 'draft:' + round }), applyAndCheck: check },
  }
  expect(await runtime.run(run)).toEqual({ status: 'paused', reason: 'Creation conflict limit reached' })
  expect(events.filter(e => e.phase === 'interrupt')).toMatchObject([{ round: limit, receiptId: 'draft:' + limit }])
  expect(await new UnifiedSessionRuntime(cold()).run({ ...run, resume: true })).toEqual({ status: 'completed' })
  expect(check).toHaveBeenCalledTimes(limit)
  expect(afterCreation).not.toHaveBeenCalled()
})

it('resets conflicts on either form of expanded reading and on progress into a new batch', async () => {
  const { runtime, options } = await fixture()
  const checked: number[] = [], previous: Array<string | undefined> = []
  let batch = 0
  const result = await runtime.run({ ...options,
    entry: { route: 'workflow' }, workflow: async () => ({ route: 'session' }),
    session: async () => ({ route: 'creation', receiptId: 'batch:' + ++batch }),
    creation: {
      author: async (round, receiptId) => {
        previous.push(receiptId)
        return { receiptId: 'draft:' + round, expandRead: batch === 1 && round === 3 }
      },
      applyAndCheck: async (_id, round) => {
        checked.push(round)
        if (round === 6) return { status: 'expand-read', receiptId: 'more' }
        return { status: round === (batch === 1 ? 9 : 3) ? 'done' : 'conflict', receiptId: 'check:' + round }
      },
    },
    afterCreation: () => ({ route: batch === 1 ? 'session' : 'local-explore' }),
    localExplore: async () => ({ route: 'reply-end' }),
  })
  expect(result).toEqual({ status: 'completed' })
  expect(checked).toEqual([1, 2, 4, 5, 6, 7, 8, 9, 1, 2, 3])
  expect(previous).toEqual(['batch:1', 'check:1', 'check:2', 'draft:3', 'check:4', 'check:5', 'more', 'check:7',
    'check:8', 'batch:2', 'check:1', 'check:2'])
})

it('checks the original mechanical identity even after a lost checkpoint, without calling the model', async () => {
  const { options, runtime, cold } = await fixture()
  const execute = vi.fn(async () => 'unexpected')
  const entry = { route: 'mechanical' as const, operationId: 'publish:0' }
  const run: UnifiedSessionRun = { ...options, entry, durability: 'exit',
    mechanical: { lookup: async () => ({ status: 'unknown' }), execute } }
  expect((await runtime.run(run)).status).toBe('paused')
  expect((await new UnifiedSessionRuntime(cold()).run({ ...run, resume: true,
    mechanical: { lookup: async () => ({ status: 'returned', receiptId: 'original' }), execute },
  })).status).toBe('completed')
  expect(execute).not.toHaveBeenCalled()
})

it.each(['open-agent', 'acp-session'] as const)('dispatches the explicit %s binding only', async route => {
  const { runtime, options } = await fixture()
  const openAgent = vi.fn(async () => 'open'), acpSession = vi.fn(async () => 'acp')
  expect((await runtime.run({ ...options, session: async () => ({ route }), openAgent, acpSession })).status).toBe('completed')
  expect(openAgent).toHaveBeenCalledTimes(route === 'open-agent' ? 1 : 0)
  expect(acpSession).toHaveBeenCalledTimes(route === 'acp-session' ? 1 : 0)
})

it.each(['exit', 'async', 'sync'] as const)('keeps hot tuples, ordered writes and parent links through cold reload (%s)', async mode => {
  const { options, store, saver, config } = await fixture()
  const writes = vi.spyOn(store, 'updateWorkflowCheckpoints'), reads = vi.spyOn(store, 'readWorkflowCheckpoints')
  const hot = new RunStoreCheckpointSaver(store, options.checkpointOwnerRunId, options.threadId, 1, mode)
  await hot.bindDefinition('fixed')
  const first = await hot.put(config, emptyCheckpoint(), { source: 'input', step: -1, parents: {} }, {})
  await hot.putWrites(first, [['regular', 'first'], ['__interrupt__', 'early']], 'task-z', 'z')
  await hot.putWrites(first, [['regular', 'ignored'], ['__interrupt__', 'updated']], 'task-z', 'z')
  await hot.putWrites(first, [['regular', 'sorted']], 'task-a', 'a')
  const next = await hot.put(first, emptyCheckpoint(), { source: 'loop', step: 0, parents: {} }, {})
  const expected = [['task-a', 'regular', 'sorted'], ['task-z', '__interrupt__', 'updated'], ['task-z', 'regular', 'first']]
  expect((await hot.getTuple(first))?.pendingWrites).toEqual(expected)
  const history = []
  for await (const tuple of hot.list(config)) history.push(tuple.config)
  expect(history).toEqual([next, first])
  expect(reads).toHaveBeenCalledTimes(mode === 'sync' ? 0 : 1)
  expect(writes).toHaveBeenCalledTimes(mode === 'sync' ? 6 : 0)
  await hot.flush()
  await hot.flush()
  expect(writes).toHaveBeenCalledTimes(mode === 'sync' ? 6 : 1)
  const cold = saver()
  expect((await cold.getTuple(first))?.pendingWrites).toEqual(expected)
  expect((await cold.getTuple(next))?.parentConfig).toEqual(first)
  await expect(cold.bindDefinition('different')).rejects.toThrow('new revision')
})

it('merges delayed changes with other writers under the store file queue and retries a failed flush', async () => {
  const { store, options, config, saver } = await fixture()
  const hot = new RunStoreCheckpointSaver(store, options.checkpointOwnerRunId, options.threadId, 1, 'async')
  await hot.bindDefinition('fixed')
  const first = await hot.put(config, emptyCheckpoint(), { source: 'input', step: -1, parents: {} }, {})
  await hot.putWrites(first, [['channel', 'delayed']], 'task-a')
  await saver().putWrites(first, [['channel', 'published']], 'task-a')
  const other = await saver().put({ configurable: { ...config.configurable, checkpoint_ns: 'other' } },
    emptyCheckpoint(), { source: 'input', step: -1, parents: {} }, {})
  vi.spyOn(store, 'updateWorkflowCheckpoints').mockRejectedValueOnce(new Error('disk unavailable'))
  await expect(hot.flush()).rejects.toThrow('disk unavailable')
  await hot.flush()
  expect((await saver().getTuple(first))?.pendingWrites).toEqual([['task-a', 'channel', 'published']])
  expect((await saver().getTuple(other))?.config).toEqual(other)
})

it('allows internal host bindings only, validates their topology and keeps v1 read-only', async () => {
  const { options, store } = await fixture()
  const legacy = { schemaVersion: 1, name: 'legacy', nodes: [{ id: 'a', kind: 'agent', task: 'old' }] }
  const host = { id: 'finish', kind: 'host' as const, hostKind: 'deliver' as const, needs: ['source'],
    payload: { result: { $ref: { node: 'source' } } } }
  const graph = { schemaVersion: 2 as const, name: 'bound', nodes: [hostTool('source'), host] }
  for (const definition of [legacy, { ...legacy, schemaVersion: 2 }, graph]) {
    expect(workflowInputSchema.safeParse({ action: 'start', definition }).success).toBe(false)
    expect(() => validateWorkflowDefinition(definition, 'execution')).toThrow()
  }
  for (const preset of ['create', 'change', 'research'])
    expect(workflowInputSchema.safeParse({ action: 'start', preset }).success).toBe(false)
  expect(() => parseWorkflowControl({ action: 'complete' })).toThrow()
  expect(validateWorkflowDefinition(legacy, 'history')).toEqual(legacy)
  const internal = { allowHostNodes: true }
  expect(() => createWorkflow({ ...graph, nodes: [graph.nodes[0], { ...host, needs: [] }] }, internal)).toThrow('transitive')
  expect(() => createWorkflow({ ...graph, nodes: [hostTool('source', ['finish']), host] }, internal)).toThrow('cycle')
  const workflow = createWorkflow(graph, internal)
  const result = await new LangGraphWorkflowHost(store).run({ ...options, ...internal, workflow,
    resolveOutput: () => 'ready', skipNode: async () => { throw new Error('unexpected skip') },
    executeNode: async node => { workflow.nodes[node.id].status = 'succeeded' },
  })
  expect(result.status).toBe('completed')
})

it('lets a fast branch check before a slow failure, preserving its receipt while the join is blocked', async () => {
  const { options, store } = await fixture()
  const workflow = createWorkflow({ schemaVersion: 2, name: 'fork', nodes: [
    hostTool('join', ['slow', 'check']), hostTool('fast'), hostTool('check', ['fast']), hostTool('slow'),
  ] })
  const checked = gate(), slowStarted = gate(), calls: string[] = []
  const result = await new LangGraphWorkflowHost(store).run({ ...options, workflow,
    resolveOutput: () => undefined, skipNode: async () => { throw new Error('unexpected skip') },
    executeNode: async node => {
      if (node.id === 'slow') {
        slowStarted.release()
        await checked.promise
        workflow.nodes.slow = { status: 'failed', error: 'failed after sibling check' }
      } else {
        if (node.id === 'fast') await slowStarted.promise
        workflow.nodes[node.id] = { status: 'succeeded', callId: 'original:' + node.id }
        if (node.id === 'check') checked.release()
      }
      calls.push(node.id)
    },
  })
  expect(result).toEqual({ status: 'paused', reason: 'failed after sibling check' })
  expect(calls).toEqual(['fast', 'check', 'slow'])
  expect(workflow.nodes.check.callId).toBe('original:check')
  expect(workflow.nodes.join.status).toBe('pending')
})

it('keeps a fork to END in one child and settles a replaced failure only through its new check', async () => {
  const { options, store, events } = await fixture()
  const workflow = createWorkflow({ schemaVersion: 2, name: 'repair', nodes: [
    hostTool('source'), hostTool('failed', ['source']), hostTool('repair', ['source']),
    hostTool('peer', ['source']), hostTool('independent'),
  ] })
  workflow.nodes.source = { status: 'succeeded', callId: 'source:0' }
  workflow.nodes.failed = { status: 'failed', callId: 'failed:0', runId: 'owner', error: 'original' }
  workflow.replacements = { failed: 'repair' }
  const calls: string[] = []
  const result = await new LangGraphWorkflowHost(store).run({ ...options, workflow,
    resolveOutput: () => undefined, skipNode: async () => { throw new Error('unexpected skip') },
    executeNode: async node => {
      calls.push(node.id)
      workflow.nodes[node.id] = { status: 'succeeded', callId: node.id + ':0' }
    },
  })
  expect(result).toEqual({ status: 'completed' })
  expect(calls.sort()).toEqual(['independent', 'peer', 'repair'])
  expect(workflow.nodes.failed).toMatchObject({ status: 'failed', callId: 'failed:0', error: 'original' })
  const namespace = (id: string) => events.find(e => e.nodeId === id && e.phase === 'start')!.namespace
  expect(namespace('independent')).toEqual([])
  expect(namespace('source')).toHaveLength(1)
  expect(namespace('repair')).toEqual(namespace('source'))
  expect(namespace('peer')).toEqual(namespace('source'))
})

it('persists executing/returned before graph flush and reconciles the same operation on repeated cold resumes', async () => {
  const { options, directory, cold } = await fixture()
  const initial = langGraphHostRecord(directory, [hostTool('effect'), hostTool('after', ['effect'])], options.checkpointOwnerRunId)
  const effects: string[] = [], queries: string[] = []
  async function run(receipt: boolean) {
    const store = cold(), record = await store.read(initial.runId) ?? initial, workflow = record.workflow!
    const save = async () => { record.version++; await store.save(record) }
    const input: LangGraphWorkflowRun = { ...options, workflow, threadId: workflow.runtime!.threadId,
      resolveOutput: () => undefined, skipNode: async () => { throw new Error('unexpected skip') },
      executeNode: async node => {
        const current = workflow.nodes[node.id]
        if (node.id === 'after') { current.status = 'succeeded'; await save(); return }
        if (current.status === 'pending' && node.kind === 'tool') {
          const callId = 'effect:0'
          Object.assign(current, { status: 'running', runId: record.runId, callId })
          record.tools.push({ callId, providerCallId: callId, requestId: 'host', origin: 'host', call: node.call, state: 'executing' })
          await save()
          expect(await cold().readWorkflowCheckpoints(record.runId, workflow.runtime!.threadId)).toBeNull()
          expect((await cold().read(record.runId))?.tools[0].state).toBe('executing')
          effects.push(callId)
        } else queries.push(current.callId!)
        if (receipt) {
          record.tools[0].state = 'returned'
          current.status = 'succeeded'
          await save()
          expect((await cold().read(record.runId))?.tools[0].state).toBe('returned')
        }
      },
    }
    return new LangGraphWorkflowHost(store).run(input)
  }
  expect((await run(false)).status).toBe('paused')
  expect((await run(false)).status).toBe('paused')
  expect((await run(true)).status).toBe('completed')
  expect(effects).toEqual(['effect:0'])
  expect(queries).toEqual(['effect:0', 'effect:0'])
  expect((await cold().read(initial.runId))?.workflow?.nodes.after.status).toBe('succeeded')
})

it('drains admitted operations before flushing on cancellation and publishes on errors', async () => {
  const { store, options, runtime, controller } = await fixture()
  const order: string[] = []
  const original = store.updateWorkflowCheckpoints.bind(store)
  vi.spyOn(store, 'updateWorkflowCheckpoints').mockImplementation(async (...args) => {
    order.push('flush')
    await original(...args)
  })
  const result = await runtime.run({ ...options, session: async () => {
    controller.abort('stop')
    await new Promise(resolve => setTimeout(resolve, 10))
    order.push('settled')
    return { route: 'reply-end' }
  } })
  expect(result.status).toBe('paused')
  expect(order).toEqual(['settled', 'flush'])
  await expect(runtime.run({ ...options, threadId: 'error', signal: new AbortController().signal,
    session: async () => { throw new Error('host error') },
  })).rejects.toThrow('host error')
  expect(order).toEqual(['settled', 'flush', 'flush'])
})
