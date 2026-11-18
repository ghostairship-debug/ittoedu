import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { buildAccounting, coverage, pairTimings, renderAccounting } from './creation-run-accounting-20261111.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const old = 'output/limited-creation-20261110-v2/24pages-YGQsyF/creation-X5e7nm/'
const files = ['limited-original-records.json', 'limited-accounting.json', 'evidence.json']
const bytes = await Promise.all(files.map(file => fs.readFile(old + file)))
const [records, accounting, evidence] = bytes.map(value => JSON.parse(value))
const original = buildAccounting(records, evidence, accounting)
assert.deepEqual(original.windows.slice(0, 3).map(window => window.milliseconds), [117331, 76689, 21319])
assert.equal(original.windows[0].categories.parentProviderInFlight.unionWallMs, 114217)
assert.equal(original.windows[2].categories.parentProviderInFlight.unionWallMs, 20633)
assert.equal(original.tree.requests, accounting.tree.requests)
assert.deepEqual(original.tree.usage, accounting.tree.usage)
for (const field of ['knownSubtotal', 'knownRequests', 'totalRequests', 'complete'])
  assert.equal(original.tree.uncachedInputTokens[field], accounting.tree.uncachedInputTokens[field])
assert.equal(original.snapshotTotals.jobsWithMetrics, 0)
assert.equal(original.milestones.originalQualifiedAt, null)
assert.equal(original.snapshotJobs.every(job => job.io === null && job.missingReason), true)
assert.equal(original.snapshotTotals.io.readMs.knownSubtotal, null)
assert.equal(original.snapshotTotals.phases.materialization.measuredWorkSumMs, null)
assert.equal(original.snapshotTotals.phases.materialization.wallAlignment, null)
assert.equal(original.capture.timingMarks, 0)

assert.deepEqual(coverage([{ start: 0, end: 10 }, { start: 5, end: 15 }, { start: 20, end: 22 }, { start: null, end: 8 }]),
  { unionWallMs: 17, observedSumMs: 22, overlappingMs: 5, intervals: [[0, 15], [20, 22]], completeIntervals: 3, unavailableIntervals: 1 })
const frozen = (model, effort) => ({ model, parameters: { reasoning: { effort } },
  connection: { id: 'existing-connection', revision: 2, provider: 'openai', protocol: 'chatgpt-responses' } })
const request = (id, model, start, end, input, cache, output) => ({ requestId: id, state: 'completed', actualModel: model,
  usage: { inputTokens: input, cachedInputTokens: cache, outputTokens: output },
  timing: { preparationStartedAt: start - 2, preparationFinishedAt: start - 1, provider: { fetchStartedAt: start, terminalEventAt: end } } })
const mark = (stage, id, wall, mono, extra = {}) => ({ stage, markId: id, wallTimeMs: wall, monotonicMs: mono,
  conversationId: 'c', taskId: 't', runId: 'root', clock: 'performance.now', clockInstanceId: 'clock', process: 'main', ...extra })
const synthetic = { rootRunId: 'root', runs: [
  { runId: 'root', createdAt: 1000, updatedAt: 1500, status: 'completed',
    input: { selection: frozen('gpt-6.1-sol', 'high'), compressionSelection: frozen('gpt-6-luna', 'low') },
    requests: [request('r', 'gpt-6.1-sol', 1030, 1090, 100, 40, 20),
      { requestId: 'comp', kind: 'context-summary', state: 'completed', actualModel: 'gpt-6-luna', usage: { inputTokens: 20, cachedInputTokens: 0, outputTokens: 5 } }], tools: [],
    workflow: { definition: { nodes: [{ id: 'p', kind: 'worker', delegation: { role: 'producer' } }] },
      nodes: { p: { status: 'completed', startedAt: 1080, finishedAt: 1240, childRunId: 'producer', jobId: 'pjob' } } } },
  { runId: 'producer', delegatedBy: { runId: 'root', jobId: 'pjob' }, createdAt: 1100, updatedAt: 1500, status: 'completed',
    input: { selection: frozen('gpt-6-luna', 'high') }, requests: [request('p', 'gpt-6-luna', 1105, 1220, 200, 100, 30)], tools: [] },
  { runId: 'checker', delegatedBy: { runId: 'root', jobId: 'cjob' }, createdAt: 1150, updatedAt: 1500, status: 'completed',
    input: { selection: frozen('gpt-6-luna', 'medium') }, requests: [request('c', 'gpt-6-luna', 1160, 1230, 100, undefined, 10)], tools: [] },
], jobs: [
  { jobId: 'pjob', runId: 'root', childRunId: 'producer', executionKind: 'native', nativeIntent: { role: 'producer' }, status: 'ready', createdAt: 1085, updatedAt: 1500,
    usage: { inputTokens: 999999, outputTokens: 999999 } },
  { jobId: 'cjob', runId: 'root', childRunId: 'checker', executionKind: 'native', frozenReview: { candidateId: 'cand' }, status: 'ready', createdAt: 1145, updatedAt: 1500 },
  { jobId: 'ro', runId: 'root', executionKind: 'readonly', requestId: 'ro-request', terminal: true, status: 'failed', createdAt: 1150, updatedAt: 1220 },
  { jobId: 'duplicate', runId: 'root', executionKind: 'readonly', requestId: 'r', terminal: true, status: 'ready', usage: { inputTokens: 999 } },
  { jobId: 'snap', runId: 'root', executionKind: 'snapshot', status: 'ready', artifacts: [{ byteLength: 20 }],
    snapshotPerformance: { startedAt: 1220, finishedAt: 1250, elapsedMs: 30,
      phases: [{ name: 'materialization', startedAt: 1220, finishedAt: 1240, milliseconds: 20, complete: true },
        { name: 'sourceBindings', startedAt: 1221, finishedAt: 1225, milliseconds: 4, complete: true }],
      io: { readMs: 2, hashMs: 1, copiedBytes: 20, parseCalls: 2, parseCacheHits: 4 } } },
], events: [
  { runId: 'producer', type: 'run.end', time: 1225 }, { runId: 'checker', type: 'run.end', time: 1235 },
  { runId: 'root', type: 'run.end', time: 1310 },
], saves: [
  { saveId: 'plan', documentId: 'md', documentName: 'plan.md', status: 'saved', time: 1050 },
  { saveId: 's', documentId: 'doc', documentName: 'product.glx', epoch: 'epoch', status: 'saving', time: 1245 },
  { saveId: 's', documentId: 'doc', documentName: 'product.glx', epoch: 'epoch', status: 'saved', time: 1260, savedBinding: { kind: 'course-v10', path: 'product.glx' } },
], documentHeads: [
  { documentId: 'doc', epoch: 'epoch', observedAt: 1240, humanEditingBlocked: true },
  { documentId: 'doc', epoch: 'epoch', observedAt: 1300, humanEditingBlocked: false },
], timings: [
  mark('creation.scope.prepare.started', 'scope:1:start', 1220, 10, { toolCallId: 'capture' }),
  mark('creation.scope.prepare.finished', 'scope:1:finish', 1230, 21, { toolCallId: 'capture' }),
  mark('creation.scope.prepare.started', 'scope:2:start', 1230, 21, { toolCallId: 'capture' }),
  mark('creation.scope.prepare.finished', 'scope:2:finish', 1240, 31, { toolCallId: 'capture' }),
  mark('writer.settlement.started', 'writer:start', 1280, 71), mark('writer.settlement.finished', 'writer:finish', 1300, 91),
  mark('creation.candidate.capture.started', 'incomplete:start', 1220, 10),
] }
const sample = buildAccounting(synthetic, { filename: 'product.glx', status: 'failed' })
assert.equal(sample.tree.requests, 5)
assert.equal(sample.tree.usage.inputTokens.knownSubtotal, 420)
assert.equal(sample.tree.usage.inputTokens.knownRequests, 4)
assert.equal(sample.tree.usage.inputTokens.complete, false)
assert.equal(sample.tree.uncachedInputTokens.knownSubtotal, 180)
assert.equal(sample.tree.uncachedInputTokens.knownRequests, 3)
assert.equal(sample.tree.usage.outputTokens.knownSubtotal, 65)
assert.equal(sample.tree.missingUsageRequests, 1)
assert.equal(sample.tree.missingProviderClockRequests, 2)
assert.equal(sample.byRole.checker.requests, 2)
assert.equal(sample.byRole.producer.requests, 1)
assert.equal(sample.byRequestKind['context-summary'].requests, 1)
assert.equal(sample.capture.duplicateRequests.length, 1)
assert.equal(sample.requests.find(item => item.requestId === 'comp').frozen.effort, 'low')
assert.equal(sample.requests.find(item => item.requestId === 'c').frozen.effort, 'medium')
assert.equal(sample.requests.every(item => item.wireEffort === null), true)
assert.equal(sample.milestones.lastProducerTerminalAt, 1225)
assert.equal(sample.milestones.firstSaved.end, 1260)
assert.equal(sample.windows[2].milliseconds, 40)
assert.equal(sample.schedules.find(item => item.jobId === 'pjob').measurementsMs.childTerminalToNodeSettled, 15)
assert.deepEqual(sample.timingIntervals.filter(item => item.stage === 'creation.scope.prepare').map(item => item.monotonicMs), [11, 10])
assert.equal(sample.timingIntervals.find(item => item.stage === 'writer.settlement').monotonicMs, 20)
assert.equal(sample.capture.timingIssues.length, 1)
assert.equal(sample.snapshotTotals.io.readMs.knownSubtotal, 2)
assert.equal(sample.milestones.originalQualifiedAt, null)
assert.equal(sample.originalStatus.evidence, 'failed')
assert.equal(renderAccounting(sample).includes('质量合格时间仍为空'), true)
const crossClock = pairTimings([mark('tool.started', 'x:start', 1, 1), mark('tool.finished', 'x:end', 3, 900, { clockInstanceId: 'other' })])
assert.equal(crossClock.intervals[0].monotonicMs, null)
assert.equal(crossClock.intervals[0].wallAlignmentMs, 2)
assert.equal(crossClock.intervals[0].complete, false)
assert.equal(crossClock.issues.length, 1)

const integrity = []
for (const [index, file] of files.entries()) {
  const before = sha(bytes[index]), after = sha(await fs.readFile(old + file)); assert.equal(before, after)
  integrity.push({ path: old + file, beforeSha256: before, afterSha256: after, unchanged: true })
}
const output = 'output/creation-remediation-20261111/accounting-preparation/selftest-' + Date.now() + '.json'
await fs.mkdir('output/creation-remediation-20261111/accounting-preparation', { recursive: true })
await fs.writeFile(output, JSON.stringify({ status: 'passed', noModelRequests: true,
  checks: ['Original 117331/76689/21319ms windows', 'Original provider unions and complete request token accounting',
    'Parallel interval union vs work sum', 'Native aggregate excluded and readonly request identity deduplicated',
    'Missing usage/cache/provider clocks remain unknown', 'Child frozen selections and compression kept separate',
    'run.end used instead of mutable updatedAt', 'GLX save excludes prior plan Markdown save',
    'Repeated scope marks pair independently', 'Incomplete and cross-clock marks never become complete',
    'No inferred quality qualification or timeout success'],
  originalRequests: original.tree.requests, originalWindows: original.windows.slice(0, 3).map(window => ({ name: window.name, milliseconds: window.milliseconds })),
  sourceIntegrity: integrity }, null, 2) + '\n', { flag: 'wx' })
console.log(JSON.stringify({ status: 'passed', output, originalRequests: original.tree.requests, zeroModel: true }))
