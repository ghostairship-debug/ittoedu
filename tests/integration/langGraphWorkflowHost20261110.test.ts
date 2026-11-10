// @vitest-environment node
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { emptyCheckpoint } from '@langchain/langgraph'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { LangGraphWorkflowHost, type LangGraphWorkflowRun } from '../../src/main/workbench/execution/LangGraphWorkflowHost'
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
async function fixture(nodes: WorkflowNode[]) {
  const directory = await temporary(), store = new ExecutionRunStore(path.join(directory, 'runs'))
  const record = langGraphHostRecord(directory, nodes), workflow = record.workflow!, outputs = new Map<string, unknown>()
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

it('uses independent child graphs so a fast worker reaches its check before its slow sibling finishes', async () => {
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
