// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionSubmissionStore } from '../../src/main/workbench/execution/ExecutionSubmissionStore'
import { EXECUTION_EVENT_CHECKPOINT, restoreExecutionEvents } from '../../src/main/workbench/execution/executionEventCheckpoint'
import * as checkpointWorker from '../../src/main/workbench/execution/executionEventCheckpointWorker'
import type { ExecutionEventInput } from '../../src/shared/workbench/executionEvents'

const roots: string[] = []
const stores: ExecutionEventStore[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.allSettled(stores.splice(0).map(store => store.flushMaintenance()))
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Invalid fixture')
    await fs.rm(root, { recursive: true, force: true })
  }
})
function event(index: number, data: ExecutionEventInput['data'] = {}): ExecutionEventInput {
  return { eventId: `event-${index}`, conversationId: 'conversation', taskId: 'task', runId: 'run', itemId: `item-${index}`,
    time: index, source: 'builtin', type: 'tool', update: 'append', data }
}
async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-event-checkpoint-')); roots.push(directory)
  const store = new ExecutionEventStore({ directory, segmentBytes: 1024, inlineBytes: 64 }); stores.push(store)
  store.retain('conversation', 'view:test')
  return { directory, store }
}
async function prefixes(directory: string) {
  const folder = path.join(directory, (await fs.readdir(directory))[0]!)
  const names = (await fs.readdir(folder)).filter(name => name.endsWith('.events')).sort()
  return { directory: folder, conversationId: 'conversation', segments: await Promise.all(names.map(async name => ({ name, size: (await fs.stat(path.join(folder, name))).size }))) }
}
describe('derived execution checkpoints over the unchanged source log', () => {
  it('1C-17 reads one record per exact lookup in a retained 1000-event segment', async () => {
    const { directory } = await fixture()
    const store = new ExecutionEventStore({ directory })
    store.retain('conversation', 'view:test')
    await store.batchAppend(Array.from({ length: 1000 }, (_, index) => event(index)))
    const segment = store['loaded'].get('conversation')!.segments[0]!
    const page = await store['scan']('conversation', segment.name, true)
    expect(page.records).toHaveLength(1000)
    let reads = 0
    for (const record of page.records) {
      const value = record.event
      Object.defineProperty(record, 'event', { get() { reads++; return value } })
    }
    for (let index = 0; index < 1000; index += 10)
      expect((await store.findEvent('conversation', 'event-' + index))?.sequence).toBe(index + 1)
    expect(reads).toBe(100)
    expect(await store.readPage({ conversationId: 'conversation', after: 998, limit: 1 })).toMatchObject({
      events: [{ sequence: 999 }], cursor: 999, hasMore: true })
  })

  it('catches up a live element card without rereading the entire segment for each new reply chunk', async () => {
    const { directory } = await fixture()
    const store = new ExecutionEventStore({ directory })
    const conversationId = 'conversation'
    store.retain(conversationId, 'run:run')
    await store.batchAppend(Array.from({ length: 1000 }, (_, index) => event(index)))
    let { cursor } = await store.readPage({ conversationId, after: 999 })
    const read = vi.spyOn(fs, 'readFile')
    for (const text of ['第一', '步', '已', '保存']) {
      const saved = await store.append({ ...event(cursor, { text }), itemId: 'reply', type: 'text' })
      const page = await store.readPage({ conversationId, after: cursor, limit: 5000 })
      expect(page.events).toEqual([saved])
      cursor = page.cursor
    }
    expect(read.mock.calls.filter(([file]) => String(file).endsWith('.events'))).toHaveLength(0)
    read.mockRestore()
    const reopened = new ExecutionEventStore({ directory })
    const page = await reopened.readPage({ conversationId, after: 999 })
    expect(page.events.map(item => item.sequence)).toEqual([1000, 1001, 1002, 1003, 1004])
    expect(page.events.map(item => item.data.text).join('')).toBe('第一步已保存')
  })

  it('keeps the checkpoint and blob errors when temporary cleanup also fails', async () => {
    const { store } = await fixture()
    vi.spyOn(fs, 'rm').mockRejectedValue(new Error('cleanup'))
    vi.spyOn(fs, 'link').mockRejectedValueOnce(new Error('blob publication'))
    await expect(store.append(event(0, { text: 'x'.repeat(100) }))).rejects.toThrow('blob publication')
    vi.spyOn(checkpointWorker, 'createExecutionCheckpointInWorker').mockRejectedValueOnce(new Error('checkpoint creation'))
    await store.batchAppend(Array.from({ length: 12 }, (_, i) => event(i)))
    await vi.waitFor(() => expect(store.getPendingState().lastMaintenanceFailure).toBe('checkpoint creation'))
  })

  it('drops drained timing buckets without losing marks queued during a flush', async () => {
    const { store } = await fixture()
    const mark = { conversationId: 'conversation', taskId: 'task', process: 'main', stage: 'tool.finished',
      clock: 'performance.now', clockInstanceId: 'test', monotonicMs: 1, wallTimeMs: 1 } as const
    const trace = store['timingTrace'], append = trace.appendBatch.bind(trace)
    let second: Promise<void> | undefined
    vi.spyOn(trace, 'appendBatch').mockImplementationOnce(async (...args) => {
      second = store.recordTiming({ ...mark, markId: 'second' })
      await append(...args)
    })
    await store.recordTiming({ ...mark, markId: 'first' })
    await second
    expect(store['timingPending'].size).toBe(0)
    expect((await store.readTiming('conversation', 'task')).map(item => item.markId)).toEqual(['first', 'second'])
  })

  it('decides whether pauses are empty after queued submission recovery finishes', async () => {
    const { directory } = await fixture()
    const submissions = new ExecutionSubmissionStore(directory)
    await submissions.pause('conversation')
    await Promise.all([submissions.list(), submissions.clearEmptyPauses(new Set())])
    expect(await submissions.pausedReason('conversation')).toBeUndefined()
    await submissions.pause('conversation')
    await fs.writeFile(path.join(directory, 'a'.repeat(64) + '.json'), '{')
    await Promise.all([submissions.list(), submissions.clearEmptyPauses(new Set())])
    expect(await submissions.pausedReason('conversation')).toBe('user')
  })

  it('restores complete facts and replays only the small tail while preserving receipts and blob ownership', async () => {
    const { directory, store } = await fixture(), long = '输出正文'.repeat(100)
    const inputs = Array.from({ length: 128 }, (_, index) => event(index, { text: `step ${index}`, status: 'completed' }))
    await store.batchAppend(inputs)
    const blob = await store.append(event(128, { output: long, status: 'completed' }))
    await store.append({ ...event(129, { status: 'running' }), source: 'external-mcp' })
    await store.append({ ...event(130, { status: 'completed' }), source: 'external-mcp', type: 'run.end' })
    await store.flushMaintenance()
    const input = await prefixes(directory), cached = await restoreExecutionEvents(input)
    expect(cached.replayedEvents).toBeLessThan(4)
    expect(cached.verifiedPrefixBytes).toBeGreaterThan(0)
    const before = await store.snapshot('conversation')
    const reopened = new ExecutionEventStore({ directory, segmentBytes: 1024, inlineBytes: 64 }); stores.push(reopened)
    reopened.retain('conversation', 'view:cold')
    expect(await reopened.snapshot('conversation')).toEqual(before)
    expect((await reopened.append(inputs[7]!)).sequence).toBe(8)
    await expect(reopened.append({ ...inputs[7]!, data: { text: 'changed' } })).rejects.toMatchObject({ code: 'event-id-conflict' })
    expect(Buffer.from(await reopened.readBlob('conversation', blob.data.outputRef!)).toString()).toBe(long)
    await expect(reopened.readBlob('other', blob.data.outputRef!)).rejects.toMatchObject({ code: 'blob-not-owned' })
    expect((await reopened.append(event(131, { text: 'tail' }))).sequence).toBe(132)
    const tail = await restoreExecutionEvents(await prefixes(directory))
    expect(tail.facts.projection.cursor).toBe(132)
    expect(tail.facts.activeExternalTools.size).toBe(0)
    expect(tail.replayedEvents).toBeLessThan(5)
  })
  it('discards a corrupt cache, still rejects corrupt committed source and repairs only an incomplete final frame', async () => {
    const { directory, store } = await fixture()
    await store.batchAppend(Array.from({ length: 40 }, (_, index) => event(index, { text: `text ${index}` })))
    await store.flushMaintenance()
    const input = await prefixes(directory), filename = path.join(input.directory, EXECUTION_EVENT_CHECKPOINT)
    const cache = await fs.readFile(filename), brokenCache = Buffer.from(cache); brokenCache[brokenCache.length - 1] ^= 1
    await fs.writeFile(filename, brokenCache)
    expect((await restoreExecutionEvents(input)).replayedEvents).toBe(40)
    await fs.writeFile(filename, cache)
    const sourceFile = path.join(input.directory, input.segments[0]!.name), source = await fs.readFile(sourceFile)
    const brokenSource = Buffer.from(source); brokenSource[60] ^= 1
    await fs.writeFile(sourceFile, brokenSource)
    await expect(restoreExecutionEvents(input)).rejects.toMatchObject({ code: 'event-corrupt' })
    await fs.writeFile(sourceFile, source)
    await fs.appendFile(sourceFile, source.subarray(0, 13))
    const reopened = new ExecutionEventStore({ directory, segmentBytes: 1024 }); stores.push(reopened)
    expect((await reopened.snapshot('conversation')).cursor).toBe(40)
    expect((await fs.stat(sourceFile)).size).toBe(source.length)
  })
  it('keeps append acknowledgement and the next append independent from a running fixed-prefix checkpoint', async () => {
    const { directory, store } = await fixture()
    const create = checkpointWorker.createExecutionCheckpointInWorker
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const maintenance = vi.spyOn(checkpointWorker, 'createExecutionCheckpointInWorker').mockImplementation(async (...args) => { await gate; return create(...args) })
    let count = 0
    while (!maintenance.mock.calls.length && count < 10) await store.append(event(count++, { text: 'one small increment' }))
    expect(maintenance).toHaveBeenCalledTimes(1)
    const frozen = maintenance.mock.calls[0]![0], frozenTail = frozen.segments.at(-1)!, captured = count
    expect((await store.append(event(count++, { text: 'same tail while cache is pending' }))).sequence).toBe(count)
    expect((await fs.stat(path.join(frozen.directory, frozenTail.name))).size).toBeGreaterThan(frozenTail.size)
    while ((await prefixes(directory)).segments.length === frozen.segments.length && count < captured + 10)
      await store.append(event(count++, { text: 'cross a new segment' }))
    expect((await prefixes(directory)).segments.length).toBeGreaterThan(frozen.segments.length)
    release(); await store.flushMaintenance()
    const restored = await restoreExecutionEvents(await prefixes(directory))
    expect(restored.facts.projection.cursor).toBe(count)
    expect(restored.replayedEvents).toBe(count - captured)
  })
})
