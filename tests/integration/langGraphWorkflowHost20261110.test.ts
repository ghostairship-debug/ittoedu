// @vitest-environment node
import { spawn } from 'node:child_process'
import { appendFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { emptyCheckpoint } from '@langchain/langgraph'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { LangGraphWorkflowHost, type LangGraphWorkflowRun, type WorkflowRuntimeStreamEvent } from '../../src/main/workbench/execution/LangGraphWorkflowHost'
import { RunStoreCheckpointSaver } from '../../src/main/workbench/execution/RunStoreCheckpointSaver'
import { reviseWorkflow } from '../../src/main/workbench/execution/workflowGraph'
import { hostTool, langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'
import type { WorkflowNode } from '../../src/shared/workbench/workflow'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
async function temporary() {
  const directory = await mkdtemp(path.join(tmpdir(), 'langgraph-host-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  return directory
}
function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve }); return { promise, release } }
async function fixture(nodes: WorkflowNode[], runId?: string) {
  const directory = await temporary(), store = new ExecutionRunStore(path.join(directory, 'runs'))
  const record = langGraphHostRecord(directory, nodes, runId), workflow = record.workflow!, outputs = new Map<string, unknown>()
  const controller = new AbortController(), calls: string[] = [], saved: string[] = []
  const save = async () => { record.version++; await store.save(record) }
  const options: LangGraphWorkflowRun = { workflow, checkpointOwnerRunId: record.runId, threadId: workflow.runtime!.threadId,
    signal: controller.signal, resolveOutput: id => outputs.get(id),
    skipNode: async (node, reason) => { Object.assign(workflow.nodes[node.id], { status: 'skipped', reason }); await save() },
    executeNode: async node => {
      calls.push(node.id)
      Object.assign(workflow.nodes[node.id], { status: 'running', callId: `${node.id}:original`, runId: record.runId })
      await save()
      outputs.set(node.id, { ok: true })
      Object.assign(workflow.nodes[node.id], { status: 'succeeded' }); await save(); saved.push(node.id)
    } }
  await save()
  return { directory, store, record, workflow, outputs, controller, calls, saved, save, options,
    run: () => new LangGraphWorkflowHost(store).run(options) }
}

it('lets a fast worker reach its check before its slow sibling finishes', async () => {
  const h = await fixture([hostTool('fast'), hostTool('fastCheck', ['fast']), hostTool('slow'), hostTool('slowCheck', ['slow']), hostTool('join', ['fastCheck', 'slowCheck'])])
  const both = gate(), slow = gate(), timeline: string[] = []
  let workers = 0
  const finish = h.options.executeNode
  h.options.executeNode = async (node, signal) => {
    timeline.push(`${node.id}.start`)
    if (node.id === 'fast' || node.id === 'slow') {
      if (++workers === 2) both.release()
      await both.promise
      if (node.id === 'slow') {
        signal.addEventListener('abort', slow.release, { once: true })
        await slow.promise
      }
    }
    if (node.id === 'fastCheck') {
      expect((await new ExecutionRunStore(path.join(h.directory, 'runs')).read(h.record.runId))?.workflow?.nodes.fast.status).toBe('succeeded')
      slow.release()
    }
    await finish(node, signal)
    timeline.push(`${node.id}.finish`)
  }
  const timeout = setTimeout(() => { both.release(); slow.release(); h.controller.abort() }, 6000)
  try { expect(await h.run()).toEqual({ status: 'completed' }) } finally { clearTimeout(timeout) }
  expect(timeline.indexOf('fastCheck.start')).toBeLessThan(timeline.indexOf('slow.finish'))
  expect(timeline.indexOf('join.start')).toBeGreaterThan(timeline.indexOf('slowCheck.finish'))
  expect(h.calls).toHaveLength(5)
}, 10000)

it.each([true, false])('advances the fork independently of D (intermediate E: %s)', async intermediate => {
  const h = await fixture([
    hostTool('F', intermediate ? ['E', 'D'] : ['C', 'D', 'B']), hostTool('D'),
    ...(intermediate ? [hostTool('E', ['C', 'B'])] : []),
    hostTool('C', ['A']), hostTool('B', ['A']), hostTool('A'),
  ])
  const duration: Record<string, number> = { A: 10, B: 20, C: 25, D: 300, E: 10 }
  const start: Record<string, number> = {}, end: Record<string, number> = {}
  const finish = h.options.executeNode, origin = performance.now()
  h.options.executeNode = async (node, signal) => {
    start[node.id] = performance.now() - origin
    if (duration[node.id]) await new Promise(resolve => setTimeout(resolve, duration[node.id]))
    await finish(node, signal)
    end[node.id] = performance.now() - origin
  }
  expect(await h.run()).toEqual({ status: 'completed' })
  const waitB = start.B - end.A, waitC = start.C - end.A
  const fastEnd = intermediate ? end.E : Math.max(end.B, end.C)
  console.info('LangGraph fork (ms)', { intermediate, waitB, waitC, endB: end.B, endC: end.C,
    endE: end.E, endD: end.D, lead: end.D - fastEnd, startF: start.F })
  expect(h.calls.sort()).toEqual(Object.keys(h.workflow.nodes).sort())
  expect(Math.min(waitB, waitC)).toBeGreaterThanOrEqual(0)
  expect(Math.max(waitB, waitC)).toBeLessThan(80)
  expect(Math.max(start.B, start.C)).toBeLessThan(Math.min(end.B, end.C))
  expect(Math.max(end.B, end.C)).toBeLessThan(end.D)
  if (intermediate) {
    expect(start.E).toBeGreaterThanOrEqual(Math.max(end.B, end.C))
    expect(end.E).toBeLessThan(end.D)
  }
  expect(start.F).toBeGreaterThanOrEqual(Math.max(fastEnd, end.D))
})

const crossing = () => [hostTool('D', ['A', 'B']), hostTool('C', ['A']), hostTool('B'), hostTool('A')]

it('finishes C before releasing B and joins A+B with only two slots across multiple layers', async () => {
  const h = await fixture([hostTool('F', ['C', 'E']), hostTool('E', ['C', 'D']), ...crossing(), hostTool('Z')])
  h.options.maxConcurrency = 2
  const bStarted = gate(), cDone = gate(), timeline: string[] = []
  const finish = h.options.executeNode
  let active = 0, peak = 0
  h.options.executeNode = async (node, signal) => {
    peak = Math.max(peak, ++active)
    timeline.push(node.id + '+')
    if (node.id === 'A') await bStarted.promise
    if (node.id === 'B') { bStarted.release(); await cDone.promise }
    await finish(node, signal)
    timeline.push(node.id + '-')
    active--
    if (node.id === 'C') cDone.release()
  }
  expect(await h.run()).toEqual({ status: 'completed' })
  expect(peak).toBe(2)
  expect(h.saved.sort()).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'Z'])
  expect(timeline.indexOf('C-')).toBeLessThan(timeline.indexOf('B-'))
  for (const node of h.workflow.definition.nodes) for (const id of node.needs ?? [])
    expect(timeline.indexOf(node.id + '+')).toBeGreaterThan(timeline.indexOf(id + '-'))
})

it('cold-resumes a crossing after the original B receipt without replaying either save or caching D', async () => {
  const h = await fixture(crossing().map(node => node.id === 'A' || node.id === 'C'
    ? { ...node, kind: 'tool' as const, call: { name: 'file.save', input: { id: node.id } } } : node))
  const events: string[] = [], finish = h.options.executeNode
  h.options.onStreamEvent = e => { events.push(e.nodeId + ':' + e.phase) }
  h.options.executeNode = async (node, signal) => {
    if (node.id !== 'B') return finish(node, signal)
    h.calls.push(node.id)
    h.workflow.nodes.B = { status: 'running', runId: h.record.runId, callId: 'B:original' }
    await h.save()
  }
  expect(await h.run()).toMatchObject({ status: 'paused', reason: expect.stringContaining('Node B awaits') })
  expect(events).toEqual(['A:start', 'B:start', 'A:finish', 'C:start', 'C:finish', 'B:interrupt'])
  const cold = new ExecutionRunStore(h.store.directory)
  const record = (await cold.read(h.record.runId))!, workflow = record.workflow!
  const { threadId } = h.options, config = { configurable: { thread_id: threadId } }
  const head = await new RunStoreCheckpointSaver(cold, record.runId, threadId, 1).getTuple(config)
  expect(head?.pendingWrites?.map(([, channel]) => channel)).toEqual(['__interrupt__'])
  expect(workflow.nodes.D.status).toBe('pending')
  const tampered = structuredClone(workflow)
  tampered.definition.nodes.find(n => n.id === 'D')!.needs = ['A']
  await expect(new LangGraphWorkflowHost(cold).run({ ...h.options, workflow: tampered }))
    .rejects.toThrow('Workflow topology changed without a new revision')
  workflow.nodes.B.status = 'succeeded'
  record.version++
  await cold.save(record)
  const restart = new ExecutionRunStore(h.store.directory), restored = (await restart.read(record.runId))!
  events.length = 0
  expect(await new LangGraphWorkflowHost(restart).run({ ...h.options, workflow: restored.workflow!,
    executeNode: async node => {
      h.calls.push(node.id)
      restored.workflow!.nodes[node.id].status = 'succeeded'
      restored.version++
      await restart.save(restored)
    },
  })).toEqual({ status: 'completed' })
  expect(h.calls).toEqual(['A', 'B', 'C', 'D'])
  expect(events).toEqual(['D:start', 'D:finish'])
})

it('cancels after a fast completion while B is active and leaves queued and dependent nodes untouched', async () => {
  const h = await fixture([...crossing(), hostTool('E', ['C']), hostTool('Z')])
  h.options.maxConcurrency = 2
  const aborted = gate(), finish = h.options.executeNode
  const started: string[] = []
  h.options.executeNode = async (node, signal) => {
    started.push(node.id)
    if (node.id === 'B') {
      signal.addEventListener('abort', aborted.release, { once: true })
      await aborted.promise
      return
    }
    await finish(node, signal)
    if (node.id === 'Z') h.controller.abort()
  }
  expect((await h.run()).status).toBe('paused')
  expect(started).toEqual(['A', 'B', 'Z'])
  const cold = await new ExecutionRunStore(h.store.directory).read(h.record.runId)
  for (const id of ['C', 'D', 'E']) expect(cold!.workflow!.nodes[id].status).toBe('pending')
})

it('keeps conditions and skipped output references on the original receipt resolver', async () => {
  const h = await fixture([hostTool('source'),
    { ...hostTool('rejected', ['source']), when: { node: 'source', path: ['ok'], equals: false } },
    { id: 'worker', kind: 'worker', task: 'consume selected input', needs: ['rejected'], inputs: { $ref: { node: 'rejected' } } },
    { ...hostTool('accepted', ['source']), when: { node: 'source', path: ['ok'], equals: true } },
    hostTool('join', ['worker', 'accepted']),
  ])
  expect(await h.run()).toEqual({ status: 'completed' })
  expect(h.calls).toEqual(['source', 'accepted', 'join'])
  expect(h.workflow.nodes.rejected.status).toBe('skipped')
  expect(h.workflow.nodes.worker.status).toBe('skipped')
  const journal = JSON.stringify(await h.store.readWorkflowCheckpoints(h.record.runId, h.options.threadId))
  expect(journal).not.toContain('consume selected input')
  expect(journal).not.toContain('original-business-body')
})

it('pauses a failed branch without losing its already started sibling and never dispatches dependents', async () => {
  const h = await fixture([hostTool('failed'), hostTool('blocked', ['failed']), hostTool('sibling'), hostTool('siblingCheck', ['sibling']), hostTool('join', ['blocked', 'siblingCheck'])])
  const started = gate(), failed = gate(); let roots = 0
  const finish = h.options.executeNode
  h.options.executeNode = async (node, signal) => {
    if (['failed', 'sibling'].includes(node.id)) { if (++roots === 2) started.release(); await started.promise }
    if (node.id === 'failed') {
      h.calls.push(node.id); Object.assign(h.workflow.nodes.failed, { status: 'failed', error: 'fixture failure' }); await h.save(); failed.release(); return
    }
    if (node.id === 'sibling') await failed.promise
    await finish(node, signal)
  }
  const result = await h.run()
  expect(result).toMatchObject({ status: 'paused', reason: 'fixture failure' })
  expect(h.calls).toEqual(['failed', 'sibling', 'siblingCheck'])
  expect(h.workflow.nodes.siblingCheck.status).toBe('succeeded')
  expect(h.workflow.nodes.blocked.status).toBe('pending')
  expect(h.workflow.nodes.join.status).toBe('pending')
})

it('cancels before the next dispatch, then recompiles a revised pending tail without replaying the settled identity', async () => {
  const h = await fixture([hostTool('first'), hostTool('oldTail', ['first'])])
  const finish = h.options.executeNode
  h.options.executeNode = async (node, signal) => { await finish(node, signal); h.controller.abort('steering') }
  expect((await h.run()).status).toBe('paused')
  expect(h.workflow.nodes.first).toMatchObject({ status: 'succeeded', callId: 'first:original' })
  expect(h.workflow.nodes.oldTail.status).toBe('pending')
  const revised = reviseWorkflow(h.workflow, { schemaVersion: 2, name: 'revised pending tail', nodes: [hostTool('first'), hostTool('newTail', ['first'])] }, 1, 'new requirement')
  h.record.workflow = revised; h.options.workflow = revised; await h.save()
  h.options.signal = new AbortController().signal
  h.options.executeNode = async node => { h.calls.push(node.id); Object.assign(revised.nodes[node.id], { status: 'succeeded', callId: `${node.id}:original`, runId: h.record.runId }); await h.save() }
  expect(await h.run()).toEqual({ status: 'completed' })
  expect(h.calls).toEqual(['first', 'newTail'])
  expect(revised.nodes.first.callId).toBe('first:original')
  const one = new RunStoreCheckpointSaver(h.store, h.record.runId, h.options.threadId, 1)
  const two = new RunStoreCheckpointSaver(h.store, h.record.runId, h.options.threadId, 2)
  expect(await one.getTuple({ configurable: { thread_id: h.options.threadId } })).toBeDefined()
  expect(await two.getTuple({ configurable: { thread_id: h.options.threadId } })).toBeDefined()
})

it('durably preserves checkpoint parents and pending-write sort/idempotency across independent store instances', async () => {
  const directory = await temporary(), owner = 'checkpoint-owner', thread = 'checkpoint-thread'
  const first = new RunStoreCheckpointSaver(new ExecutionRunStore(directory), owner, thread, 1)
  const second = new RunStoreCheckpointSaver(new ExecutionRunStore(directory), owner, thread, 1)
  await first.bindDefinition('fixed-topology')
  await expect(second.bindDefinition('changed-topology')).rejects.toThrow('new revision')
  const initial = emptyCheckpoint(), next = emptyCheckpoint()
  const config = await first.put({ configurable: { thread_id: thread } }, initial, { source: 'input', step: -1, parents: {} }, {})
  await Promise.all([
    first.putWrites(config, [['ordered', 'late']], 'task-z', 'z'),
    second.putWrites(config, [['ordered', 'early']], 'task-a', 'a'),
  ])
  await first.putWrites(config, [['ordered', 'must-not-overwrite']], 'task-a', 'a')
  await first.putWrites(config, [['__error__', 'old']], 'task-error', 'b')
  await second.putWrites(config, [['__error__', 'new']], 'task-error', 'b')
  const child = await second.put(config, next, { source: 'loop', step: 0, parents: {} }, {})
  const cold = new RunStoreCheckpointSaver(new ExecutionRunStore(directory), owner, thread, 1)
  expect((await cold.getTuple(child))?.parentConfig).toEqual(config)
  expect((await cold.getTuple(config))?.pendingWrites).toEqual([
    ['task-a', 'ordered', 'early'], ['task-error', '__error__', 'new'], ['task-z', 'ordered', 'late'],
  ])
  const history = []
  for await (const tuple of cold.list({ configurable: { thread_id: thread } })) history.push(tuple)
  expect(history).toHaveLength(2)
  await expect(cold.deleteThread('someone-else')).rejects.toThrow('another run owner')
  await cold.deleteThread(thread)
  expect(await cold.getTuple(config)).toBeUndefined()
})

async function child(mode: string, directory: string) {
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const process = spawn(globalThis.process.execPath, ['node_modules/tsx/dist/cli.mjs', 'tests/fixtures/langGraphColdRecovery20261110.ts', mode, directory], {
      cwd: globalThis.process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      env: { ...globalThis.process.env, LANGCHAIN_TRACING_V2: 'false', LANGSMITH_TRACING: 'false' },
    })
    let output = ''
    process.stdout.on('data', value => { output += value }); process.stderr.on('data', value => { output += value })
    process.on('error', reject); process.on('close', code => resolve({ code, output }))
  })
}

it('resumes a nested asymmetric diamond in a new process with the original B receipt and both barriers intact', async () => {
  // X forks to J and the inner diamond. A also feeds E directly, so its
  // static edge must signal that barrier without bypassing B or C -> G.
  const h = await fixture([
    hostTool('F', ['K', 'D']), hostTool('K', ['J', 'E']), hostTool('J', ['X']),
    hostTool('E', ['G', 'A', 'B']), hostTool('G', ['C']), hostTool('C', ['A']),
    hostTool('B', ['A']), hostTool('A', ['X']), hostTool('D'), hostTool('X'),
  ], 'cold-graph')
  const events: WorkflowRuntimeStreamEvent[] = []
  h.options.onStreamEvent = event => { events.push(event) }
  const finish = h.options.executeNode, callId = 'B:original'
  h.options.executeNode = async (node, signal) => {
    if (node.id !== 'B' || node.kind !== 'tool') return finish(node, signal)
    Object.assign(h.workflow.nodes.B, { status: 'running', callId, runId: h.record.runId })
    h.record.tools.push({ callId, providerCallId: callId, requestId: 'host', origin: 'host', call: node.call, state: 'executing' })
    await h.save()
    await appendFile(path.join(h.directory, 'effects.txt'), callId + '\n')
  }
  expect(await h.run()).toMatchObject({ status: 'paused', reason: expect.stringContaining('Node B awaits') })
  expect(events.filter(e => e.phase === 'interrupt').map(e => e.nodeId)).toEqual(['B'])
  const namespace = events.find(e => e.phase === 'start' && e.nodeId === 'B')!.namespace
  expect(namespace).toEqual([])
  expect(events.filter(e => e.phase === 'interrupt')).toMatchObject([{ nodeId: 'B', namespace }])
  const saved = ['A', 'C', 'D', 'G', 'J', 'X']
  expect(h.saved.sort()).toEqual(saved)
  for (const id of ['E', 'K', 'F']) expect(h.workflow.nodes[id].status).toBe('pending')

  // A cold read with a different declaration order must reach exactly the
  // pending operation. The already finished siblings must not even start.
  const store = new ExecutionRunStore(path.join(h.directory, 'runs'))
  const record = (await store.read(h.record.runId))!, workflow = record.workflow!
  workflow.definition.nodes.reverse()
  for (const node of workflow.definition.nodes) node.needs?.reverse()
  events.length = 0
  const queries: string[] = []
  const pending = await new LangGraphWorkflowHost(store).run({ ...h.options, workflow,
    executeNode: async node => { queries.push(workflow.nodes[node.id].callId!) },
  })
  expect(pending.status).toBe('paused')
  expect(queries).toEqual([callId])
  expect(events.filter(e => e.phase === 'start')).toMatchObject([{ nodeId: 'B', namespace }])

  record.tools[0].state = 'returned'
  record.version++
  await store.save(record)
  const resumed = await child('recover', h.directory)
  expect(resumed, resumed.output).toEqual({ code: 0, output: '' })
  const result = JSON.parse(await readFile(path.join(h.directory, 'recovery-result.json'), 'utf8'))
  expect(result.result.status).toBe('completed')
  expect(result.effects).toEqual([callId])
  expect(result.nodes.B).toMatchObject({ status: 'succeeded', callId })
  for (const id of saved) expect(result.nodes[id]).toMatchObject({ status: 'succeeded', callId: id + ':original' })
  const final = (await new ExecutionRunStore(path.join(h.directory, 'runs')).read(record.runId))!
  expect(final.tools.map(tool => tool.callId)).toEqual([callId, 'stable:E:0', 'stable:K:0', 'stable:F:0'])
}, 20000)

it('recovers in a new process after the original effect receipt committed but before its graph checkpoint', async () => {
  const directory = await temporary()
  expect(await child('crash-receipt', directory)).toEqual({ code: 71, output: '' })
  const resumed = await child('recover', directory)
  expect(resumed, resumed.output).toEqual({ code: 0, output: '' })
  const result = JSON.parse(await readFile(path.join(directory, 'recovery-result.json'), 'utf8'))
  expect(result.result.status).toBe('completed')
  expect(result.effects).toEqual(['stable:effect:0'])
  expect(result.nodes.after.status).toBe('succeeded')
  const files = await readdir(path.join(directory, 'runs'))
  const checkpointFile = files.find(name => name.includes('.workflow-'))!
  const journal = await readFile(path.join(directory, 'runs', checkpointFile), 'utf8')
  const stored = JSON.parse(journal) as { checkpoints: Array<{ checkpoint: [string, string]; metadata: [string, string] }>; writes: Array<{ value: [string, string] }> }
  const decoded = [...stored.checkpoints.flatMap(row => [row.checkpoint, row.metadata]), ...stored.writes.map(row => row.value)]
    .map(([, value]) => Buffer.from(value, 'base64').toString('utf8')).join('\n')
  expect(decoded).not.toContain('original-business-body')
}, 20000)

it('keeps a crash with no reliable effect receipt paused across repeated cold continuations', async () => {
  const directory = await temporary()
  expect(await child('crash-unknown', directory)).toEqual({ code: 72, output: '' })
  for (let attempt = 0; attempt < 2; attempt++) {
    const resumed = await child('recover', directory)
    expect(resumed, resumed.output).toEqual({ code: 0, output: '' })
    const result = JSON.parse(await readFile(path.join(directory, 'recovery-result.json'), 'utf8'))
    expect(result.result.status).toBe('paused')
    expect(result.effects).toEqual(['stable:effect:0'])
    expect(result.nodes.effect).toMatchObject({ status: 'running', callId: 'stable:effect:0' })
    expect(result.nodes.after.status).toBe('pending')
  }
  expect((await readFile(path.join(directory, 'queries.txt'), 'utf8')).trim().split('\n')).toEqual(['stable:effect:0', 'stable:effect:0'])
}, 25000)
