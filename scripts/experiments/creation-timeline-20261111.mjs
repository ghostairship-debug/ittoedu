import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const original = 'output/limited-creation-20261110-v2/24pages-YGQsyF/creation-X5e7nm'
const target = 'output/creation-remediation-20261111/performance'
const hash = value => createHash('sha256').update(value).digest('hex')
const files = ['limited-original-records.json', 'limited-accounting.json']
const bytes = await Promise.all(files.map(file => fs.readFile(path.join(original, file))))
const [records, accounting] = bytes.map(bytes => JSON.parse(bytes))
const root = records.runs.find(run => run.runId === records.rootRunId)
const base = root.createdAt
const point = (name, time, source, detail = {}) => ({ name, time, rootOffsetMs: time - base, source, ...detail })
const interval = (name, start, end, source, detail = {}) => ({ name, start, end, milliseconds: end - start, source, ...detail })
const nodes = accounting.nodeIntervals
const producers = nodes.filter(node => node.stage === 'production')
const candidates = nodes.filter(node => node.tool === 'workflow.candidate')
const children = records.runs.filter(run => run.runId !== root.runId)
const firstProducer = Math.min(...producers.map(node => node.startedAt))
// updatedAt can advance when later parent settlement records a receipt; only the
// original run.end event timestamps actual child completion.
const childEnds = records.events.filter(event => event.type === 'run.end' && children.some(run => run.runId === event.runId))
const lastProducer = Math.max(...childEnds.map(event => event.time))
const lastCandidate = Math.max(...candidates.map(node => node.finishedAt))
const save = records.saves.find(save => save.status === 'saved'), saving = records.saves.find(item => item.saveId === save.saveId && item.status === 'saving')
const unlock = accounting.unlocks.find(item => item.documentId === save.documentId)
const rootTools = root.tools.map((tool, index) => {
  const events = records.events.map((event, index) => ({ event, index })).filter(({ event }) => event.runId === root.runId && event.type === 'tool' && event.itemId === tool.callId)
  const execute = events.find(({ event }) => event.data.status === 'running'
    && typeof event.data.label === 'string' && !event.data.label.startsWith('正在准备'))
  const first = events[0]
  return { name: tool.call.name, callId: tool.callId, receipt: tool.receiptTime,
    preparationObservedAt: first?.event.time, startedAt: execute?.event.time,
    executionStartSource: execute ? `limited-original-records.json/events/${execute.index}` : null,
    receiptSource: `limited-original-records.json/runs/${records.runs.indexOf(root)}/tools/${index}/receiptTime` }
})
const providers = records.runs.flatMap((run, runIndex) => run.requests.map((request, requestIndex) => ({
  runId: run.runId, requestId: request.requestId, source: `limited-original-records.json/runs/${runIndex}/requests/${requestIndex}/timing`,
  ...request.timing, start: request.timing?.provider?.fetchStartedAt, end: request.timing?.provider?.terminalEventAt,
}))).filter(request => Number.isFinite(request.start) && Number.isFinite(request.end))
const parentProviders = providers.filter(request => request.runId === root.runId)
const clippedUnion = (list, start, end) => {
  const clipped = list.map(i => [Math.max(start, i.start), Math.min(end, i.end)]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0])
  const merged = []
  for (const value of clipped) { const previous = merged.at(-1); if (previous && value[0] <= previous[1]) previous[1] = Math.max(previous[1], value[1]); else merged.push([...value]) }
  return { milliseconds: merged.reduce((sum, [a, b]) => sum + b - a, 0), intervals: merged }
}
const describeWindow = (name, start, end) => {
  const provider = clippedUnion(parentProviders, start, end)
  const tools = rootTools.filter(tool => Number.isFinite(tool.startedAt)).map(tool => ({ start: tool.startedAt, end: tool.receipt }))
  const toolUnion = clippedUnion(tools, start, end)
  const preparation = parentProviders.map(request => ({ start: request.preparationStartedAt, end: request.preparationFinishedAt }))
  const prepUnion = clippedUnion(preparation, start, end)
  const covered = clippedUnion([...parentProviders, ...tools, ...preparation], start, end)
  return { name, start, end, milliseconds: end - start, parentProviderInFlight: provider, parentToolExecution: toolUnion,
    parentRequestPreparation: prepUnion, notAssignedToThoseIntervalsMs: end - start - covered.milliseconds,
    note: 'Provider wall time includes server/model/network/streaming; CPU vs network cannot be split. Tool preparation events can overlap provider streaming; only explicit execution events bound tool intervals. Coverage unions are not summed.' }
}
const childRows = producers.map(node => {
  const run = children.find(run => run.runId === node.childRunId)
  const requests = providers.filter(request => request.runId === run.runId).sort((a, b) => a.start - b.start)
  const commits = records.events.filter(event => event.runId === run.runId && event.type === 'document.commit')
  const ended = childEnds.find(event => event.runId === run.runId)
  const job = records.jobs.find(job => job.jobId === node.jobId)
  return { nodeId: node.nodeId, childRunId: run.runId, jobId: node.jobId,
    nodeStart: point('worker node started', node.startedAt, `limited-accounting.json/nodeIntervals/${nodes.indexOf(node)}/startedAt`),
    jobCreated: job ? point('Job created', Date.parse(job.createdAt), `limited-original-records.json/jobs/${records.jobs.indexOf(job)}/createdAt`) : null,
    childCreated: point('child Run created', run.createdAt, `limited-original-records.json/runs/${records.runs.indexOf(run)}/createdAt`),
    firstRequestPreparation: requests[0] ? point('first model request preparation', requests[0].preparationStartedAt, requests[0].source) : null,
    firstFetch: requests[0] ? point('first provider fetch', requests[0].start, requests[0].source) : null,
    firstCommit: commits.length ? point('first actual document commit', commits[0].time, `limited-original-records.json/events/${records.events.indexOf(commits[0])}`) : null,
    childTerminal: point('child run.end', ended.time, `limited-original-records.json/events/${records.events.indexOf(ended)}`),
    nodeSettled: point('worker node settled', node.finishedAt, `limited-accounting.json/nodeIntervals/${nodes.indexOf(node)}/finishedAt`),
    providerInFlight: clippedUnion(requests, run.createdAt, ended.time) }
})
const candidateRows = candidates.map(node => {
  const snapshot = rootTools.find(tool => tool.callId === `${node.callId}:snapshot`)
  const raw = root.tools.find(tool => tool.callId === `${node.callId}:snapshot`)
  const jobId = raw?.result?.data?.job, job = records.jobs.find(job => job.jobId === jobId)
  return { nodeId: node.nodeId, jobId, start: node.startedAt, end: node.finishedAt, milliseconds: node.finishedAt - node.startedAt,
    snapshotStartedAt: snapshot?.startedAt ?? null, snapshotAcceptedAt: snapshot?.receipt ?? null,
    jobCreatedAt: job ? Date.parse(job.createdAt) : null, jobReadyAt: job ? Date.parse(job.updatedAt) : null,
    logicalFiles: job?.artifacts?.length ?? null, logicalBytes: job?.artifacts?.reduce((s, a) => s + a.byteLength, 0) ?? null,
    readMs: null, copyMs: null, hashMs: null, dependencyAnalysisMs: null, parseCalls: null,
    source: [`limited-accounting.json/nodeIntervals/${nodes.indexOf(node)}`, `limited-original-records.json/jobs/${records.jobs.indexOf(job)}`],
    missingReason: 'Original snapshot receipts contain Job/node lifecycle only; per-stage IO/parse/hash timing was not recorded.' }
})
const gate = nodes.find(node => node.nodeId === 'delivery:gate'), saveNode = nodes.find(node => node.nodeId === 'delivery:save')
const tail = [
  interval('last producer Run ended → last candidate node settled', lastProducer, lastCandidate, 'child terminal + last candidate node'),
  interval('last candidate node settled → delivery gate started', lastCandidate, gate.startedAt, 'candidate + delivery node times'),
  interval('delivery gate', gate.startedAt, gate.finishedAt, `limited-accounting.json/nodeIntervals/${nodes.indexOf(gate)}`),
  interval('delivery gate settled → save node started', gate.finishedAt, saveNode.startedAt, 'delivery nodes'),
  interval('save node started → saving notification', saveNode.startedAt, saving.time, 'save node + original saving event'),
  interval('saving → saved', saving.time, save.time, `limited-original-records.json/saves/${records.saves.indexOf(saving)}..${records.saves.indexOf(save)}`),
]
const rootEnd = records.events.find(event => event.runId === root.runId && event.type === 'run.end')
const finalProvider = parentProviders.at(-1)
const result = { originalFiles: files.map((file, i) => ({ path: path.join(original, file), sha256: hash(bytes[i]) })),
  rootRunId: root.runId, rootAccepted: point('accepted root Run', base, `limited-original-records.json/runs/${records.runs.indexOf(root)}/createdAt`),
  windows: [describeWindow('accepted root → first producer node', base, firstProducer),
    describeWindow('last producer Run terminal → saved', lastProducer, save.time), describeWindow('saved → observed unlock', save.time, unlock.observedUnlockedAt)],
  parentRequests: parentProviders.map(request => ({ requestId: request.requestId, source: request.source, start: request.start, end: request.end,
    milliseconds: request.end - request.start, preparationStartedAt: request.preparationStartedAt, preparationFinishedAt: request.preparationFinishedAt,
    provider: request.provider })), parentTools: rootTools, workers: childRows, candidates: candidateRows, postProduction: tail,
  ending: { lastProviderTerminal: point('final provider terminal', finalProvider.end, finalProvider.source),
    unlock: point('human editing unlocked notification', unlock.observedUnlockedAt, 'limited-accounting.json/unlocks/0'),
    rootEnd: point('root run.end event', rootEnd.time, `limited-original-records.json/events/${records.events.indexOf(rootEnd)}`),
    afterFinalProviderMs: unlock.observedUnlockedAt - finalProvider.end, writerStopStartedAt: null, writerStopFinishedAt: null,
    lockNotificationToUiPaintMs: null, missingReason: 'No original timestamps for writer stop/settle substeps or rendered lock projection; unlock is original synchronous DocumentHost notification, not measured UI paint.' },
  originalT1Qualified: null,
  interpretation: 'All five producers/candidates overlap. Each duration is its own interval; union coverage, not parallel sums, describes root wall time. This is original observed evidence, not a new creation run.' }
await fs.mkdir(target, { recursive: true })
assert.deepEqual(result.windows.map(window => window.milliseconds), [117331, 76689, 21319])
assert(result.postProduction.every(part => part.milliseconds >= 0))
assert.equal(result.postProduction.reduce((sum, part) => sum + part.milliseconds, 0), 76689)
await fs.writeFile(path.join(target, 'original-timeline.json'), JSON.stringify(result, null, 2))
for (const [index, file] of files.entries()) if (hash(await fs.readFile(path.join(original, file))) !== hash(bytes[index])) throw new Error('Original evidence changed')
process.stdout.write(JSON.stringify({ windows: result.windows, postProduction: tail, ending: result.ending }, null, 2) + '\n')
