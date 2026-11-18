import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

// Read-only evidence analysis. This module imports no product service, provider,
// launcher or execution engine. All output is new; retained inputs are hashed.
const fields = ['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens', 'reasoningTokens', 'totalTokens']
const finite = value => typeof value === 'number' && Number.isFinite(value)
const counter = value => finite(value) && value >= 0
const time = value => finite(value) ? value : typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null
const at = (array, name) => (array ?? []).map((value, index) => ({ ...value, source: `limited-original-records.json/${name}/${index}` }))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const point = (value, source) => ({ time: time(value), source: source ?? null })
const duration = (start, end) => finite(start) && finite(end) && end >= start ? end - start : null
const extrema = (values, direction) => { const known = values.filter(finite); return known.length ? Math[direction](...known) : null }

export function coverage(rows, start = -Infinity, end = Infinity) {
  const valid = rows.filter(row => finite(row.start) && finite(row.end) && row.end >= row.start)
    .map(row => [Math.max(start, row.start), Math.min(end, row.end)]).filter(([a, b]) => b >= a).sort((a, b) => a[0] - b[0])
  const merged = []
  for (const row of valid) {
    const previous = merged.at(-1)
    if (previous && row[0] <= previous[1]) previous[1] = Math.max(previous[1], row[1])
    else merged.push([...row])
  }
  const observedSumMs = valid.reduce((sum, [a, b]) => sum + b - a, 0)
  const unionWallMs = merged.reduce((sum, [a, b]) => sum + b - a, 0)
  return { unionWallMs, observedSumMs, overlappingMs: observedSumMs - unionWallMs, intervals: merged,
    completeIntervals: valid.length, unavailableIntervals: rows.filter(row => !finite(row.start) || !finite(row.end) || row.end < row.start).length }
}

function totals(requests) {
  const subtotal = get => {
    const known = requests.map(get).filter(counter)
    return { knownSubtotal: !requests.length ? 0 : known.length ? known.reduce((sum, value) => sum + value, 0) : null,
      knownRequests: known.length, totalRequests: requests.length, complete: known.length === requests.length }
  }
  return { requests: requests.length, usage: Object.fromEntries(fields.map(field => [field, subtotal(request => request.usage[field])])),
    uncachedInputTokens: subtotal(request => counter(request.usage.inputTokens) && counter(request.usage.cachedInputTokens)
      && request.usage.inputTokens >= request.usage.cachedInputTokens ? request.usage.inputTokens - request.usage.cachedInputTokens : null),
    missingUsageRequests: requests.filter(request => fields.every(field => request.usage[field] === null)).length,
    missingActualModelRequests: requests.filter(request => !request.actualModel).length,
    missingProviderClockRequests: requests.filter(request => !finite(request.start) || !finite(request.end)).length,
    requestStates: Object.fromEntries([...new Set(requests.map(request => request.state))].map(state => [state, requests.filter(request => request.state === state).length])) }
}

const safeSelection = selection => selection ? { model: selection.model ?? null,
  effort: selection.parameters?.reasoning?.effort ?? null, connectionId: selection.connection?.id ?? null,
  connectionRevision: selection.connection?.revision ?? null, provider: selection.connection?.provider ?? null,
  protocol: selection.connection?.protocol ?? null } : null
const roleForJob = job => job?.frozenReview || job?.executionKind === 'readonly' ? 'checker'
  : job?.nativeIntent?.role === 'repair' ? 'repair' : job?.nativeIntent?.role === 'producer' ? 'producer' : 'other'

export function pairTimings(marks) {
  const buckets = new Map(), issues = []
  for (const mark of marks) {
    const match = /^(.*)\.(started|finished)$/.exec(mark.stage ?? '')
    if (!match) continue
    // request.finished is a standalone lifecycle mark; its provider bounds are
    // in RunStore. There is deliberately no request.started counterpart.
    if (match[1] === 'request') continue
    const stem = String(mark.markId).replace(match[1] === 'save' ? /:(saving|saved|failed)$/ : /:(start|end|finish)$/, '')
    const key = JSON.stringify([mark.conversationId, mark.taskId, mark.runId ?? '', match[1], mark.toolCallId ?? '', stem])
    const bucket = buckets.get(key) ?? { stage: match[1], stem, starts: [], ends: [] }
    bucket[match[2] === 'started' ? 'starts' : 'ends'].push(mark); buckets.set(key, bucket)
  }
  return { intervals: [...buckets.values()].map(bucket => {
    const start = bucket.starts.length === 1 ? bucket.starts[0] : undefined
    const end = bucket.ends.length === 1 ? bucket.ends[0] : undefined
    const sameClock = start && end && start.process === end.process && start.clockInstanceId === end.clockInstanceId
      && start.clock === 'performance.now' && end.clock === 'performance.now'
    const monotonicMs = sameClock ? duration(start.monotonicMs, end.monotonicMs) : null
    if (bucket.starts.length !== 1 || bucket.ends.length !== 1) issues.push({ stage: bucket.stage, stem: bucket.stem,
      starts: bucket.starts.map(mark => mark.source), finishes: bucket.ends.map(mark => mark.source), reason: 'Missing or ambiguous original pair; no inferred endpoint.' })
    if (start && end && !sameClock) issues.push({ stage: bucket.stage, stem: bucket.stem, reason: 'Clock identities differ; only wall alignment estimate is available.' })
    return { stage: bucket.stage, runId: start?.runId ?? end?.runId ?? null, toolCallId: start?.toolCallId ?? end?.toolCallId ?? null,
      stem: bucket.stem, start: time(start?.wallTimeMs), end: time(end?.wallTimeMs), monotonicMs,
      wallAlignmentMs: duration(time(start?.wallTimeMs), time(end?.wallTimeMs)), clockInstanceId: sameClock ? start.clockInstanceId : null,
      complete: !!start && !!end && monotonicMs !== null,
      startSource: start?.source ?? null, endSource: end?.source ?? null,
      startDetail: start?.detail ?? null, endDetail: end?.detail ?? null }
  }), issues }
}

export function buildAccounting(records, evidence = {}, existingAccounting = {}) {
  const runs = at(records.runs, 'runs'), jobs = at(records.jobs, 'jobs'), events = at(records.events, 'events')
  const marks = at(Array.isArray(records.timings) ? records.timings : records.timings?.marks, 'timings')
  const root = runs.find(run => run.runId === records.rootRunId)
  if (!root) throw new Error('Original root Run is absent; cannot construct its timeline')
  const runById = new Map(runs.map(run => [run.runId, run])), jobById = new Map(jobs.map(job => [job.jobId, job]))
  const roles = new Map(runs.map(run => [run.runId, run.runId === root.runId ? 'root'
    : roleForJob(jobById.get(run.delegatedBy?.jobId) ?? jobs.find(job => job.childRunId === run.runId))]))
  const ends = new Map(runs.map(run => [run.runId, events.filter(event => event.runId === run.runId && event.type === 'run.end').at(-1)]))
  const pairing = pairTimings(marks), timing = pairing.intervals
  const nodes = runs.flatMap(run => (run.workflow?.definition?.nodes ?? []).map((node, index) => {
    const state = run.workflow?.nodes?.[node.id] ?? {}, job = jobById.get(state.jobId)
    const role = job ? roleForJob(job) : node.kind === 'worker' ? node.delegation?.role === 'repair' ? 'repair' : 'producer'
      : ['delegate.readonly', 'workflow.interaction-review'].includes(node.call?.name) ? 'checker' : 'mechanical'
    return { ownerRunId: run.runId, nodeId: node.id, label: node.label ?? null, kind: node.kind,
      tool: node.call?.name ?? null, role, needs: node.needs ?? [], status: state.status ?? null,
      error: state.error ?? null,
      callId: state.callId ?? null, childRunId: state.childRunId ?? null, jobId: state.jobId ?? null,
      start: time(state.startedAt), end: time(state.finishedAt),
      source: `${run.source}/workflow/definition/nodes/${index}`, stateSource: `${run.source}/workflow/nodes/${node.id}` }
  }))
  const requests = [], duplicateRequests = [], requestById = new Map()
  const addRequest = request => {
    const key = request.requestId || `missing-identity:${request.source}`
    if (requestById.has(key)) { duplicateRequests.push({ requestId: request.requestId,
      countedSource: requestById.get(key).source, excludedSource: request.source }); return }
    requestById.set(key, request); requests.push(request)
  }
  for (const run of runs) for (const [index, request] of (run.requests ?? []).entries()) {
    const selectionKey = request.kind === 'context-summary' ? 'compressionSelection' : request.kind === 'visual-analysis' ? 'visionSelection' : 'selection'
    const selected = run.input?.[selectionKey] ?? run.input?.selection
    const source = `${run.source}/requests/${index}`, provider = request.timing?.provider ?? {}
    addRequest({ owner: 'run', runId: run.runId, role: roles.get(run.runId), kind: request.kind ?? 'conversation',
      requestId: request.requestId ?? null, state: request.state ?? null, failure: request.failure ?? null, source,
      actualModel: request.actualModel ?? null, frozen: safeSelection(selected),
      finishReason: request.finishReason ?? null, finishDetails: request.finishDetails ?? null,
      frozenSource: `${run.source}/input/${run.input?.[selectionKey] ? selectionKey : 'selection'}`,
      requestSelectionReceipt: request.selection ?? null, wireEffort: null,
      usage: Object.fromEntries(fields.map(field => [field, counter(request.usage?.[field]) ? request.usage[field] : null])),
      inputOutputDuplicateReceipt: { inputTokens: request.inputTokens ?? null, outputTokens: request.outputTokens ?? null },
      start: time(provider.fetchStartedAt), end: time(provider.terminalEventAt), provider,
      preparation: { start: time(request.timing?.preparationStartedAt), end: time(request.timing?.preparationFinishedAt) },
      firstContentWaitMs: request.firstContentWaitMs ?? null, firstEventWaitMs: request.firstEventWaitMs ?? null,
      payload: request.payload ?? null })
  }
  for (const job of jobs.filter(job => job.executionKind === 'readonly' && job.requestId)) {
    const parent = runById.get(job.runId)
    addRequest({ owner: 'readonly-job', runId: job.runId, jobId: job.jobId, role: 'checker', kind: 'readonly',
      requestId: job.requestId, state: job.terminal ? job.status === 'ready' ? 'completed' : 'failed' : 'sending',
      failure: job.failure ?? null, source: job.source, actualModel: job.actualModel ?? null,
      frozen: safeSelection(parent?.input?.selection), frozenSource: parent ? `${parent.source}/input/selection` : null,
      configuredModel: job.configuredModel ?? null, connectionId: job.connectionId ?? null,
      requestSelectionReceipt: null, wireEffort: null,
      usage: Object.fromEntries(fields.map(field => [field, counter(job.usage?.[field]) ? job.usage[field] : null])),
      start: null, end: null, preparation: { start: null, end: null },
      jobCreatedAt: time(job.createdAt), jobUpdatedAt: time(job.updatedAt),
      missingProviderClockReason: 'Original readonly Job has no provider fetch/terminal clock; Job lifetime is not provider duration.' })
  }
  const tools = runs.flatMap(run => (run.tools ?? []).map((tool, index) => {
    const same = events.filter(event => event.runId === run.runId && event.type === 'tool' && event.itemId === tool.callId)
    const executing = same.find(event => event.data?.status === 'running' && typeof event.data?.label === 'string'
      && !event.data.label.startsWith('正在准备'))
    const trace = timing.filter(mark => mark.stage === 'tool' && mark.runId === run.runId && mark.toolCallId === tool.callId)
    const measured = trace.length === 1 ? trace[0] : undefined
    const input = tool.call?.input ?? {}, name = tool.call?.name ?? '', targetPath = input.path ?? input.destination ?? input.name ?? null
    let category = 'other-host-tool'
    if (name === 'task.note') category = 'planning-record'
    else if (/^(skills\.|sources\.|source\.|context\.|tools\.load$)/.test(name) || ['project.list', 'project.read', 'file.read'].includes(name)) category = 'materials-or-inspection'
    else if (['file.create', 'project.apply'].includes(name)) category = run.runId === root.runId ? 'root-skeleton-or-shared-edit' : 'child-authoring'
    else if (typeof targetPath === 'string' && /\.md$/i.test(targetPath)) category = 'planning-file-operation'
    else if (name === 'job.wait') category = 'job-wait'
    else if (name.startsWith('delegate.')) category = 'delegation-dispatch'
    else if (name === 'workflow') category = 'workflow-wrapper'
    else if (name === 'workflow.candidate') category = 'candidate-capture'
    else if (name === 'workflow.snapshot') category = 'snapshot-acceptance'
    else if (name === 'workflow.review-gate') category = input.mode === 'delivery' ? 'delivery-gate' : 'review-gate'
    else if (['file.save', 'task.delivery'].includes(name)) category = 'save-or-delivery'
    return { runId: run.runId, role: roles.get(run.runId), callId: tool.callId, requestId: tool.requestId ?? null,
      name, category, targetPath, state: tool.state ?? null, resultKind: tool.result?.kind ?? null,
      inputAction: input.action ?? null, inputIntent: input.intent ?? null, inputMode: input.mode ?? null,
      editCount: Array.isArray(input.edits) ? input.edits.length : null,
      resultData: tool.result?.kind === 'read' ? { commit: tool.result.data?.commit ?? null,
        usability: tool.result.data?.usability ?? null, delivery: tool.result.data?.delivery ?? null,
        receipt: tool.result.data?.receipt ?? null, diagnosticCodes: (tool.result.data?.diagnostics ?? []).map(item => item.code) } : null,
      error: tool.result?.kind === 'error' ? { code: tool.result.code, message: tool.result.message } : null,
      start: measured?.start ?? time(executing?.time), end: measured?.end ?? time(tool.receiptTime),
      startSource: measured?.startSource ?? executing?.source ?? null,
      endSource: measured?.endSource ?? (finite(tool.receiptTime) ? `${run.source}/tools/${index}/receiptTime` : null),
      source: `${run.source}/tools/${index}`, preparationObservedAt: time(same[0]?.time),
      boundary: 'Tool bounds include its awaits. Streamed argument preparation is excluded; this is not a CPU measurement.' }
  }))
  const saveFacts = at(records.saves, 'saves')
  const saves = saveFacts.filter(save => save.status === 'saved').map(save => {
    const start = saveFacts.find(other => other.saveId === save.saveId && other.documentId === save.documentId && other.status === 'saving')
    return { ...save, start: time(start?.time), end: time(save.time), milliseconds: duration(time(start?.time), time(save.time)), startSource: start?.source ?? null }
  })
  const unlocks = [], held = new Map()
  for (const head of at(records.documentHeads, 'documentHeads')) {
    const key = `${head.documentId}:${head.epoch}`, previous = held.get(key)
    if (previous?.humanEditingBlocked === true && head.humanEditingBlocked === false) unlocks.push({ documentId: head.documentId,
      epoch: head.epoch, revision: head.revision, observedAt: time(head.observedAt), source: head.source,
      lastObservedLockedAt: time(previous.observedAt), previousSource: previous.source })
    held.set(key, head)
  }
  const wantedName = path.basename(evidence.creationCase?.outputName ?? evidence.filename ?? '')
  const matchingSaves = saves.filter(save => wantedName && (save.documentName === wantedName || path.basename(save.savedBinding?.path ?? '') === wantedName))
  const productSaves = matchingSaves.length ? matchingSaves : saves.filter(save => save.savedBinding?.kind === 'course-v10' || /\.glx$/i.test(save.documentName ?? ''))
  const firstSave = [...productSaves].sort((a, b) => a.end - b.end)[0]
  const unlock = firstSave ? unlocks.find(value => value.documentId === firstSave.documentId && value.epoch === firstSave.epoch && value.observedAt >= firstSave.end) : undefined
  const producers = nodes.filter(node => node.role === 'producer')
  const dispatchedProducers = runs.filter(run => roles.get(run.runId) === 'producer')
  const firstProducer = extrema(producers.map(node => node.start), 'min')
  const producerTerminals = dispatchedProducers.map(run => ends.get(run.runId))
  const lastProducer = producerTerminals.length && producerTerminals.every(Boolean) ? extrema(producerTerminals.map(event => time(event.time)), 'max') : null
  const lastCandidate = extrema(nodes.filter(node => node.tool === 'workflow.candidate').map(node => node.end), 'max')
  const rootEnd = time(ends.get(root.runId)?.time), rootStart = time(root.createdAt)
  const parentRequests = requests.filter(request => request.owner === 'run' && request.runId === root.runId)
  const parentTools = tools.filter(tool => tool.runId === root.runId)
  const parentPreparation = parentRequests.map(request => request.preparation)
  function window(name, start, end, source) {
    if (!finite(start) || !finite(end) || end < start) return { name, start, end, milliseconds: null, source, missingReason: 'One endpoint is absent or reversed in original observations.' }
    const categories = { parentProviderInFlight: parentRequests, wholeTreeProviderInFlight: requests,
      parentRequestPreparation: parentPreparation, parentToolBounds: parentTools,
      parentPlanningRecord: parentTools.filter(tool => ['planning-record', 'planning-file-operation'].includes(tool.category)),
      parentMaterialsInspection: parentTools.filter(tool => tool.category === 'materials-or-inspection'),
      parentSkeletonOrSharedEdit: parentTools.filter(tool => tool.category === 'root-skeleton-or-shared-edit'),
      parentDelegationDispatch: parentTools.filter(tool => tool.category === 'delegation-dispatch'),
      parentJobWait: parentTools.filter(tool => tool.category === 'job-wait'),
      candidateCapture: timing.filter(mark => mark.stage === 'creation.candidate.capture'),
      snapshotSealing: timing.filter(mark => mark.stage === 'creation.seal'),
      writerSettlement: timing.filter(mark => mark.stage === 'writer.settlement' && mark.runId === root.runId), saveFacts: saves }
    const covered = coverage([...parentRequests, ...parentPreparation, ...parentTools,
      ...timing.filter(mark => mark.runId === root.runId)], start, end)
    return { name, start, end, milliseconds: end - start, source,
      categories: Object.fromEntries(Object.entries(categories).map(([key, rows]) => [key, coverage(rows, start, end)])),
      parentObservedCoverage: covered, unassignedToParentObservedIntervalsMs: end - start - covered.unionWallMs }
  }
  const windows = [window('accepted-root-to-first-producer', rootStart, firstProducer, [root.source, 'producer node.startedAt']),
    window('last-producer-terminal-to-first-saved', lastProducer, firstSave?.end ?? null, ['producer run.end events', firstSave?.source ?? null]),
    window('first-saved-to-observed-unlock', firstSave?.end ?? null, unlock?.observedAt ?? null, [firstSave?.source ?? null, unlock?.source ?? null]),
    window('accepted-root-to-run-end', rootStart, rootEnd, [root.source, ends.get(root.runId)?.source ?? null]),
    window('first-saved-to-root-end', firstSave?.end ?? null, rootEnd, [firstSave?.source ?? null, ends.get(root.runId)?.source ?? null])]
  const schedules = jobs.filter(job => job.childRunId || ['native', 'readonly'].includes(job.executionKind)).map(job => {
    const child = runById.get(job.childRunId), node = nodes.find(node => node.jobId === job.jobId || child && node.childRunId === child.runId)
    const childRequests = requests.filter(request => request.owner === 'run' && request.runId === child?.runId)
    const first = [...childRequests].filter(request => finite(request.start)).sort((a, b) => a.start - b.start)[0]
    const end = ends.get(child?.runId), dependencies = (node?.needs ?? []).map(id => nodes.find(other => other.ownerRunId === node.ownerRunId && other.nodeId === id))
    const dependencyReady = dependencies.length && dependencies.every(value => finite(value?.end)) ? extrema(dependencies.map(value => value.end), 'max') : null
    const jobCreated = time(job.createdAt), childCreated = time(child?.createdAt)
    return { jobId: job.jobId, executionKind: job.executionKind, role: roleForJob(job), childRunId: job.childRunId ?? null,
      parentRunId: job.runId, status: job.status, schedulingReceipt: job.scheduling ?? null,
      dependenciesReadyAt: dependencyReady, nodeStarted: node ? point(node.start, node.stateSource) : null,
      jobCreated: point(jobCreated, `${job.source}/createdAt`), childCreated: child ? point(childCreated, `${child.source}/createdAt`) : null,
      firstRequestPreparation: first ? point(first.preparation.start, `${first.source}/timing/preparationStartedAt`) : null,
      firstProviderFetch: first ? point(first.start, `${first.source}/timing/provider/fetchStartedAt`) : null,
      firstCommit: events.filter(event => event.runId === child?.runId && event.type === 'document.commit').map(event => point(event.time, event.source))[0] ?? null,
      childTerminal: end ? point(end.time, end.source) : null, nodeSettled: node ? point(node.end, node.stateSource) : null,
      measurementsMs: { readyDependenciesToNode: duration(dependencyReady, node?.start), nodeToJobCreated: duration(node?.start, jobCreated),
        jobToChildCreated: duration(jobCreated, childCreated), childCreatedToFetch: duration(childCreated, first?.start),
        childTerminalToNodeSettled: duration(time(end?.time), node?.end) },
      boundary: 'Queue, materialization and setup are not separated unless original phase receipts exist. updatedAt is not child terminal time.' }
  })
  const snapshots = jobs.filter(job => job.executionKind === 'snapshot').map(job => {
    const metrics = job.snapshotPerformance
    const raw = runs.flatMap(run => (run.tools ?? []).filter(tool => tool.call?.name === 'workflow.snapshot' && tool.result?.data?.job === job.jobId)
      .map(tool => ({ runId: run.runId, callId: tool.callId, candidateCallId: tool.callId.replace(/:snapshot$/, '') })))[0]
    return { jobId: job.jobId, runId: job.runId, status: job.status, source: job.source, candidate: raw ?? null,
      logicalFiles: job.artifacts?.length ?? null,
      logicalBytes: Array.isArray(job.artifacts) && job.artifacts.every(artifact => counter(artifact.byteLength))
        ? job.artifacts.reduce((sum, artifact) => sum + artifact.byteLength, 0) : null,
      start: time(metrics?.startedAt), end: time(metrics?.finishedAt), elapsedMs: metrics?.elapsedMs ?? null,
      phases: (metrics?.phases ?? []).map((phase, index) => ({ ...phase, start: time(phase.startedAt), end: time(phase.finishedAt), source: `${job.source}/snapshotPerformance/phases/${index}` })),
      io: metrics?.io ?? null,
      missingReason: metrics ? null : 'Original Job has no snapshotPerformance; IO, hash, parser and phase timing remain unknown.' }
  })
  const phaseNames = [...new Set(['sourcePreparation', 'sourceBindings', 'materialization', 'dependencyAnalysis', 'sealing', 'receiptSettlement',
    ...snapshots.flatMap(snapshot => snapshot.phases.map(phase => phase.name))])]
  const snapshotPhaseTotals = Object.fromEntries(phaseNames.map(name => {
    const phases = snapshots.flatMap(snapshot => snapshot.phases.filter(phase => phase.name === name))
    const known = phases.filter(phase => counter(phase.milliseconds))
    return [name, { measuredWorkSumMs: known.length ? known.reduce((sum, phase) => sum + phase.milliseconds, 0) : snapshots.length ? null : 0,
      wallAlignment: phases.length ? coverage(phases) : null,
      complete: known.length === phases.length && phases.length === snapshots.length && phases.every(phase => phase.complete), measurements: phases.length }]
  }))
  const ioFields = [...new Set(['sourceFiles', 'sourceBytes', 'copiedFiles', 'copiedBytes', 'linkedCopies', 'sealedFiles', 'sealedBytes', 'linkedArtifacts',
    'readFiles', 'readBytes', 'readMs', 'hashCalls', 'hashBytes', 'hashMs', 'parseCalls', 'parseCacheHits', 'mediaParseCalls', 'mediaParseCacheHits',
    ...snapshots.flatMap(snapshot => Object.keys(snapshot.io ?? {}))])]
  const snapshotIo = Object.fromEntries(ioFields.map(field => {
    const known = snapshots.filter(snapshot => counter(snapshot.io?.[field]))
    return [field, { knownSubtotal: known.length ? known.reduce((sum, snapshot) => sum + snapshot.io[field], 0) : null,
      knownJobs: known.length, totalJobs: snapshots.length, complete: known.length === snapshots.length }]
  }))
  const runRows = runs.map(run => ({ runId: run.runId, role: roles.get(run.runId), status: run.status,
    delegatedBy: run.delegatedBy ?? null, start: time(run.createdAt), end: time(ends.get(run.runId)?.time),
    endSource: ends.get(run.runId)?.source ?? null, updatedAt: time(run.updatedAt), source: run.source,
    frozen: safeSelection(run.input?.selection), compression: safeSelection(run.input?.compressionSelection),
    vision: safeSelection(run.input?.visionSelection), frozenConcurrency: run.input?.nativeConcurrencyLimit ?? null,
    requests: totals(requests.filter(request => request.owner === 'run' && request.runId === run.runId)) }))
  const missingNativeChildren = jobs.filter(job => job.executionKind === 'native' && job.childRunId && !runById.has(job.childRunId)).map(job => ({ jobId: job.jobId, childRunId: job.childRunId, source: job.source }))
  const readonlyWithoutRequestId = jobs.filter(job => job.executionKind === 'readonly' && !job.requestId).map(job => ({ jobId: job.jobId, status: job.status, source: job.source }))
  const topLevelRoots = records.rootRuns ?? null
  const continuation = finite(lastProducer) ? parentTools.filter(tool => finite(tool.start) && tool.start >= lastProducer) : []
  const continuationRequests = finite(lastProducer) ? parentRequests.filter(request => finite(request.start) && request.start >= lastProducer) : []
  const commits = events.filter(event => event.runId === root.runId && event.type === 'document.commit')
    .map(event => ({ time: event.time, callId: event.itemId?.replace(/:commit$/, ''), ...event.data, source: event.source }))
  const toolErrors = tools.filter(tool => tool.error).map(tool => ({ runId: tool.runId, role: tool.role, callId: tool.callId,
    name: tool.name, time: tool.end, error: tool.error, source: tool.source }))
  const cleanupStopAt = time(evidence.cleanupStop?.requestedAt)
  return { schemaVersion: 1, generatedAt: new Date().toISOString(), rootRunId: root.runId, policy: records.policy ?? evidence.creationCase?.acceptance?.policy ?? null,
    originalStatus: { evidence: evidence.status ?? null, root: root.status, failure: evidence.failure ?? null },
    originalReadErrors: records.readErrors ?? [], timingTasks: records.timingTasks ?? null,
    capture: { capturedAt: records.capturedAt ?? null, installedAt: records.installedAt ?? null, rootRuns: topLevelRoots,
      runs: runs.length, jobs: jobs.length, events: events.length, timingMarks: marks.length, timingPairs: timing.length,
      capturedRunIds: runs.map(run => run.runId), missingNativeChildren, readonlyWithoutRequestId,
      runsWithoutRequestArray: runs.filter(run => !Array.isArray(run.requests)).map(run => run.runId),
      requestsWithoutIdentity: requests.filter(request => !request.requestId).map(request => request.source),
      duplicateRequests, timingIssues: pairing.issues },
    milestones: { rootAccepted: point(rootStart, `${root.source}/createdAt`), firstProducerAt: firstProducer,
      lastProducerTerminalAt: lastProducer, lastCandidateSettledAt: lastCandidate, firstSaved: firstSave ?? null,
      saveSelectionBasis: matchingSaves.length ? 'Matched requested product filename' : 'First original course-v10/GLX save; no plan Markdown save substituted',
      unlock: unlock ?? null, rootTerminal: point(rootEnd, ends.get(root.runId)?.source),
      originalQualifiedAt: null, qualityT1: null, qualityAcceptance: evidence.status === 'failed'
        ? 'not qualified: original experiment failed; no accepted quality timestamp'
        : 'pending root independent quality assessment; saving, mechanical gates and run completion do not certify the work' },
    windows, requests, runs: runRows, nodes, tools, schedules, timingIntervals: timing,
    observationWindow: { configuredMs: evidence.modelTimeoutMs ?? null,
      exhausted: typeof evidence.failure === 'string' && /Timeout\s+\d+ms exceeded while waiting on the predicate/.test(evidence.failure),
      originalFailure: evidence.failure ?? null, pollStartedAt: null, pollExpiredAt: null,
      cleanupStop: evidence.cleanupStop ?? null, rootAcceptedToCleanupStopMs: duration(rootStart, cleanupStopAt),
      cleanupStopToRootTerminalMs: duration(cleanupStopAt, rootEnd),
      cleanupStopToObservedUnlockMs: duration(cleanupStopAt, unlock?.observedAt),
      harnessStartedAt: time(evidence.startedAt), harnessFinishedAt: time(evidence.finishedAt),
      boundary: 'The original timeout is an observation limit. Poll start/expiry instants were not persisted; no root.createdAt + limit synthetic endpoint is used. cleanupStop.requestedAt is the actual later stop request, after failure capture. A stopped request can have a local terminal timestamp while its upstream outcome and usage remain unknown.' },
    parentContinuation: { window: window('last-producer-terminal-to-root-end', lastProducer, rootEnd,
      ['producer run.end events', ends.get(root.runId)?.source ?? null]),
      requests: totals(continuationRequests), requestIds: continuationRequests.map(request => request.requestId),
      requestBoundary: 'Whole requests whose actual fetch begins after last producer terminal; no token prorating by elapsed time.',
      tools: continuation,
      authoring: continuation.filter(tool => ['project.apply', 'object.insert', 'object.update', 'file.write', 'file.patch'].includes(tool.name)),
      documentCommits: commits.filter(commit => finite(lastProducer) && commit.time >= lastProducer),
      planningFileOperations: continuation.filter(tool => tool.category === 'planning-file-operation'),
      boundary: 'These are original parent operations after producers ended. Calls, document commits, planning-file changes, inspection, input actions, exports and saves remain separate; the entire interval is not writer settlement.' },
    failures: { runs: runs.filter(run => ['partial', 'failed', 'stopped', 'interrupted'].includes(run.status)).map(run => ({ runId: run.runId,
      status: run.status, failure: run.failure ?? null, terminalEvent: ends.get(run.runId) ?? null, source: run.source })),
      requests: requests.filter(request => request.state !== 'completed'),
      providerProtocolErrors: requests.filter(request => request.failure?.kind === 'protocol'),
      tools: toolErrors, toolCodes: Object.fromEntries([...new Set(toolErrors.map(tool => tool.error.code))].map(code => [code, toolErrors.filter(tool => tool.error.code === code).length])),
      nodes: nodes.filter(node => node.status === 'failed'), deliveryNodes: nodes.filter(node => node.nodeId.startsWith('delivery:')),
      jobs: jobs.filter(job => job.terminal && job.status !== 'ready').map(job => ({ jobId: job.jobId, status: job.status, reason: job.reason ?? null, source: job.source })),
      readyJobsWithPartialChild: jobs.filter(job => job.status === 'ready' && ['partial', 'failed', 'stopped', 'interrupted'].includes(runById.get(job.childRunId)?.status))
        .map(job => ({ jobId: job.jobId, childRunId: job.childRunId, childStatus: runById.get(job.childRunId).status, source: job.source })),
      boundary: 'Provider protocol failures, tool input/state protocol errors, partial child outcomes and harness observation failure are distinct. A ready Job does not imply its child goal passed.' },
    snapshotJobs: snapshots, snapshotTotals: { phases: snapshotPhaseTotals, io: snapshotIo,
      jobsWithMetrics: snapshots.filter(snapshot => snapshot.io).length, totalJobs: snapshots.length,
      boundary: 'Each Job is measured separately. Phase nesting and parallel Jobs make sums non-wall-time. readMs/hashMs are per-operation work sums with no per-operation interval alignment. copiedBytes are materialization writes. sealedFiles/sealedBytes count fallback artifact writes only, while linkedArtifacts counts artifact hardlinks. Total logical bytes come from artifacts[].byteLength, not sealedBytes; physical inode totals require the separate storage audit.' },
    saves, unlocks, tree: totals(requests), byRole: Object.fromEntries(['root', 'producer', 'checker', 'repair', 'other'].map(role => [role, totals(requests.filter(request => request.role === role))])),
    byRequestKind: Object.fromEntries([...new Set(requests.map(request => request.kind))].map(kind => [kind, totals(requests.filter(request => request.kind === kind))])),
    byActualModel: Object.fromEntries([...new Set(requests.map(request => request.actualModel ?? 'unknown'))].map(model => [model, totals(requests.filter(request => (request.actualModel ?? 'unknown') === model))])),
    existingAccountingCrossCheck: { observedRequestCount: existingAccounting.tree?.requests ?? null,
      recomputedRequestCount: requests.length, countsAgree: existingAccounting.tree?.requests === undefined ? null : existingAccounting.tree.requests === requests.length },
    modelPolicyEvidence: evidence.remediationModelPolicy ?? null,
    observedPlanning: evidence.remediationPlanning ?? null,
    boundary: [
      'No model/provider/engine is called. Source logs are read only and compared by SHA-256 before and after analysis.',
      'Request identities are counted once across RunStore and readonly Jobs. Native Job aggregate usage is excluded to avoid counting its child requests twice.',
      'Known token subtotals are not estimates for missing requests. Cached and reasoning tokens are subsets, never added again; uncached=input-cached only when both original fields exist and are consistent.',
      'Frozen model/effort is original selection evidence; persisted request/actualModel receipts are separate. No independent wire reasoning-effort claim is made.',
      'Provider fetch-to-terminal includes service/model/network/streaming. It is not software startup. Tool bounds also include awaits.',
      'Timing-pair duration uses one matching monotonic clock only. Wall dates align independent sources approximately. Category coverage unions overlap and must not be summed.',
      'DocumentHost unlock is the synchronous notification observation, not measured UI paint. No quality pass or timeout success is inferred.' ] }
}

const number = value => value === null || value === undefined ? '缺失' : typeof value === 'number' ? value.toLocaleString('en-US', { maximumFractionDigits: 3 }) : String(value)
const seconds = value => finite(value) ? (value / 1000).toFixed(3) : '缺失'
const cell = value => String(value ?? '缺失').replaceAll('|', '\\|').replaceAll('\n', ' ')
export function renderAccounting(report) {
  const token = value => `${number(value.knownSubtotal)}${value.complete ? '' : `（${value.knownRequests}/${value.totalRequests} 已知）`}`
  const rows = [
    '# 新创作实验：原树分段与请求用量审计', '',
    `原根 Run：\`${report.rootRunId}\`；策略：${cell(report.policy)}；原根状态：${cell(report.originalStatus.root)}；实验状态：${cell(report.originalStatus.evidence)}。`, '',
    '**质量合格时间仍为空。** 本报告核算已有证据；最终质量由原截图、原生对象及实际课堂路径另行判定。', '',
    '## 时间窗口', '', '| 窗口 | 墙钟秒 | 父请求在途并集秒 | 父请求准备并集秒 | 父工具区间并集秒 | 未落入父原记录区间秒 |', '|---|---:|---:|---:|---:|---:|' ]
  for (const window of report.windows) rows.push(`| ${cell(window.name)} | ${seconds(window.milliseconds)} | ${seconds(window.categories?.parentProviderInFlight.unionWallMs)} | ${seconds(window.categories?.parentRequestPreparation.unionWallMs)} | ${seconds(window.categories?.parentToolBounds.unionWallMs)} | ${seconds(window.unassignedToParentObservedIntervalsMs)} |`)
  rows.push('', '请求在途包含模型、服务、网络和流式返回。工具区间包括其等待；规划文件/工作笔记、材料读取、共享页面建立、调度与 Job 等待在 JSON 的各窗口分类和 tools 中逐项列出。各列存在重叠，不能相加得到墙钟。未归属时间不自动解释成软件 CPU。', '',
    '## 观察窗口与真实停止结算', '',
    `观察窗口配置 ${seconds(report.observationWindow.configuredMs)} 秒；原断言记录窗口耗尽：${report.observationWindow.exhausted}。这不是任务完成或质量通过。poll 开始/超时瞬间没有独立时间字段，保持缺失；不以 root.createdAt 加配置上限伪造截止时刻。`, '',
    `实际 cleanupStop.requestedAt：${number(report.observationWindow.cleanupStop?.requestedAt)}。根受理至 stop 请求 ${seconds(report.observationWindow.rootAcceptedToCleanupStopMs)} 秒；stop 请求至原 run.end ${seconds(report.observationWindow.cleanupStopToRootTerminalMs)} 秒；至原解锁通知 ${seconds(report.observationWindow.cleanupStopToObservedUnlockMs)} 秒。`, '',
    '## 父任务在生产者结束后的继续活动', '',
    `最后 producer run.end 至根 run.end ${seconds(report.parentContinuation.window.milliseconds)} 秒；其中父请求在途并集 ${seconds(report.parentContinuation.window.categories?.parentProviderInFlight.unionWallMs)} 秒。该区间内开始的父请求 ${report.parentContinuation.requests.requests} 次，原工具调用 ${report.parentContinuation.tools.length} 次、正式文档修改 ${report.parentContinuation.documentCommits.length} 次。各次请求完整用量单独计入，没有按区间比例分摊 Token。`, '',
    '| 父制作或计划文件操作 | 相对根受理秒 | 目标 | 原结果 | 文档版本 |', '|---|---:|---|---|---:|')
  for (const tool of report.parentContinuation.authoring) rows.push(`| ${cell(tool.name)} | ${seconds(finite(tool.end) ? tool.end - report.milestones.rootAccepted.time : null)} | ${cell(tool.targetPath)} | ${cell(tool.error?.code ?? tool.resultData?.commit ?? tool.resultKind)} | ${number(tool.resultData?.receipt?.revision)} |`)
  rows.push('', '其他观察、输入、点击、导出、保存和笔记均在 JSON 的 parentContinuation.tools 原序列中。该整段不记作保存或 writer 结算。', '',
    '## 失败与协议错误', '',
    `非 completed 的 Run ${report.failures.runs.length} 个；未完成请求 ${report.failures.requests.length} 个；provider kind=protocol 请求 ${report.failures.providerProtocolErrors.length} 个；原工具错误 ${report.failures.tools.length} 个。它们与观察窗口断言失败分别保留，不合并为一种“协议错误”。`, '',
    '| 原工具错误码 | 次数 |', '|---|---:|')
  for (const [code, count] of Object.entries(report.failures.toolCodes)) rows.push(`| ${cell(code)} | ${count} |`)
  rows.push('', '| 原交付节点 | 状态 |', '|---|---|')
  for (const node of report.failures.deliveryNodes) rows.push(`| ${cell(node.nodeId)} | ${cell(node.status)} |`)
  rows.push('', `ready Job 中原子 Run 为 partial/failed/stopped/interrupted 的有 ${report.failures.readyJobsWithPartialChild.length} 个；Job ready 不等于目标完成。最后被停止请求的原 failure/outcome 和缺失 usage 均在 JSON，未将其计成零。`, '',
    '## 完整树请求与 Token', '', '| 角色 | 请求数 | 输入 | 缓存输入 | 非缓存输入 | 输出 | 推理（输出子集） | 缺失用量请求 |', '|---|---:|---:|---:|---:|---:|---:|---:|')
  for (const [role, total] of [['全树', report.tree], ...Object.entries(report.byRole)]) rows.push(`| ${role} | ${total.requests} | ${token(total.usage.inputTokens)} | ${token(total.usage.cachedInputTokens)} | ${token(total.uncachedInputTokens)} | ${token(total.usage.outputTokens)} | ${token(total.usage.reasoningTokens)} | ${total.missingUsageRequests} |`)
  rows.push('', '只按原 requestId 计一次；native Job 聚合不重复相加。context-summary 压缩、readonly Job 与实际模型分项见 JSON。缺失字段保留未知，已知小计不代表完整总量。', '',
    '## 各 Run 的冻结选择', '', '| 角色 / Run | 状态 | 冻结模型 | 冻结 effort | 压缩模型 / effort | 请求数 |', '|---|---|---|---|---|---:|')
  for (const run of report.runs) rows.push(`| ${run.role} / ${run.runId} | ${cell(run.status)} | ${cell(run.frozen?.model)} | ${cell(run.frozen?.effort)} | ${cell(run.compression?.model)} / ${cell(run.compression?.effort)} | ${run.requests.requests} |`)
  rows.push('', '子 Run 按自己的原冻结选择核对；不强制整树等于根模型。实际 request.selection / actualModel 回执与冻结选择分列。原记录不含线上的 reasoning 参数，因此不声称独立证明 wire effort。', '',
    '## 候选封存分段', '', '| 阶段 | 测得工作量秒合计 | 墙钟对齐并集秒 | 重叠秒 | 记录数 |', '|---|---:|---:|---:|---:|')
  for (const [name, total] of Object.entries(report.snapshotTotals.phases)) rows.push(`| ${name} | ${seconds(total.measuredWorkSumMs)} | ${seconds(total.wallAlignment?.unionWallMs)} | ${seconds(total.wallAlignment?.overlappingMs)} | ${total.measurements} |`)
  rows.push('', `snapshotPerformance 有记录 ${report.snapshotTotals.jobsWithMetrics}/${report.snapshotTotals.totalJobs} 个 Job。读、复制、哈希、两层解析和硬链接计数：`, '', '| 计数 | 原测得小计 | 完整性 |', '|---|---:|---|')
  for (const [name, total] of Object.entries(report.snapshotTotals.io)) rows.push(`| ${name} | ${number(total.knownSubtotal)} | ${total.knownJobs}/${total.totalJobs} 个 Job |`)
  rows.push('', 'copiedBytes 是材料写入字节；sealedFiles/sealedBytes 只计封存时回退复制的文件/字节，成功硬链接在 linkedArtifacts 中。完整封存逻辑字节来自 snapshotJobs.logicalBytes，不能用 sealedBytes 代替；实体数与实体字节由专门的 inode 存储审计给出。hashMs/readMs 是工作量和，不具有逐操作墙钟起止。阶段本身存在嵌套，不能相加。', '',
    '## 新增捕获与结算标记', '', '| Run / 阶段 | 同时钟秒 | 墙钟对齐秒 | 起止完整 |', '|---|---:|---:|---|')
  for (const mark of report.timingIntervals.filter(mark => /^(creation\.|writer\.)/.test(mark.stage))) rows.push(`| ${mark.runId} / ${mark.stage} | ${seconds(mark.monotonicMs)} | ${seconds(mark.wallAlignmentMs)} | ${mark.complete} |`)
  rows.push('', '## 证据完整性', '',
    `原数据包含 ${report.capture.runs} 个 Run、${report.capture.jobs} 个 Job、${report.capture.events} 个事件、${report.capture.timingMarks} 个 TimingTrace mark。重复 requestId 排除 ${report.capture.duplicateRequests.length} 条；缺失 native 子 Run ${report.capture.missingNativeChildren.length} 个；缺失 requestId 的 readonly Job ${report.capture.readonlyWithoutRequestId.length} 个；不完整/歧义计时对 ${report.capture.timingIssues.length} 个。`, '',
    `原采集 readErrors：${report.originalReadErrors.length}。父剩余活动从正式保存事实计算到原 DocumentHost 解锁通知，并另列到 run.end。UI 绘制完成没有时间证据。`, '',
    '每个请求、节点、Job、保存/解锁及计时区间带原 JSON 来源指针。输入文件的前后 SHA-256、命令与输出身份见 source-integrity.json；JSON 保留全部区间与缺失原因。', '',
    ...report.boundary.map(value => `- ${value}`), '')
  return rows.join('\n')
}

export async function analyzeEvidence(evidenceFile, outputDirectory, options = {}) {
  const evidencePath = path.resolve(evidenceFile), originalBytes = new Map()
  const read = async filename => { const resolved = path.resolve(filename), bytes = await fs.readFile(resolved); originalBytes.set(resolved, bytes); return JSON.parse(bytes) }
  const evidence = await read(evidencePath), directory = path.dirname(evidencePath)
  const resolveOriginal = async (reference, fallback) => {
    for (const candidate of [...(reference ? [path.resolve(reference), path.resolve(directory, reference)] : []), path.join(directory, fallback)]) {
      try { if ((await fs.stat(candidate)).isFile()) return candidate } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    throw new Error('Required original evidence file is absent: ' + fallback)
  }
  const recordsPath = await resolveOriginal(evidence.limitedObservation?.originals, 'limited-original-records.json')
  const accountingPath = await resolveOriginal(evidence.limitedObservation?.summary, 'limited-accounting.json')
  const records = await read(recordsPath), previous = await read(accountingPath)
  const report = buildAccounting(records, evidence, previous)
  const optionalRead = async filename => { try { return await read(filename) } catch (error) { if (error.code === 'ENOENT') return null; throw error } }
  const outer = path.dirname(directory), finished = await optionalRead(path.join(outer, 'finished.json'))
  const launch = await optionalRead(path.join(outer, 'launch.json'))
  const supervisor = options.supervisorFile ? await read(options.supervisorFile) : null
  if (supervisor && !['passed', 'failed', 'cancelled', 'timed-out', 'timeout'].includes(supervisor.status)) throw new Error('Supervisor has not reached an observed terminal outcome')
  report.executionSupervision = { finished, supervisor, launch: launch ? { mode: launch.mode, case: launch.case, policy: launch.policy,
    buildId: launch.buildId, timeoutMs: launch.timeoutMs, model: launch.model, effort: launch.effort,
    startedAt: launch.startedAt, maximumRootSubmissions: launch.maximumRootSubmissions, automaticRootRetry: launch.automaticRootRetry } : null }
  report.retainedArtifactIntegrity = []
  const planningName = evidence.creationCase?.acceptance?.planning?.filename
  for (const filename of [evidence.filename, planningName && evidence.workspace ? path.join(evidence.workspace, planningName) : null].filter(Boolean)) {
    try { const resolved = path.resolve(filename), bytes = await fs.readFile(resolved); originalBytes.set(resolved, bytes)
      report.retainedArtifactIntegrity.push({ path: resolved, bytes: bytes.length, sha256: sha(bytes), exists: true }) }
    catch (error) { if (error.code !== 'ENOENT') throw error; report.retainedArtifactIntegrity.push({ path: filename, exists: false, sha256: null }) }
  }
  const output = path.resolve(outputDirectory ?? path.join(directory, 'readonly-accounting-' + Date.now()))
  await fs.mkdir(output, { recursive: true })
  const targets = ['accounting.json', 'RESULT.md', 'source-integrity.json'].map(name => path.join(output, name))
  for (const target of targets) {
    if (originalBytes.has(target)) throw new Error('Output would replace an original input')
    try { await fs.stat(target); throw new Error('Refusing to overwrite existing analysis output: ' + target) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  const integrity = []
  for (const [filename, bytes] of originalBytes) {
    const after = await fs.readFile(filename), beforeDigest = sha(bytes), afterDigest = sha(after)
    if (beforeDigest !== afterDigest) throw new Error('Original evidence changed during analysis: ' + filename)
    integrity.push({ path: filename, bytes: bytes.length, beforeSha256: beforeDigest, afterSha256: afterDigest, unchanged: true })
  }
  await fs.writeFile(targets[0], JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  await fs.writeFile(targets[1], renderAccounting(report), { flag: 'wx' })
  await fs.writeFile(targets[2], JSON.stringify({ analyzedAt: new Date().toISOString(), inputs: integrity,
    script: { path: fileURLToPath(import.meta.url), sha256: sha(await fs.readFile(fileURLToPath(import.meta.url))) },
    command: process.argv, noModelRequests: true, originalInputsUnchanged: true }, null, 2) + '\n', { flag: 'wx' })
  return { output, rootRunId: report.rootRunId, status: report.originalStatus, requests: report.tree.requests,
    windows: report.windows.map(value => ({ name: value.name, milliseconds: value.milliseconds })),
    timingMarks: report.capture.timingMarks, snapshotMetricsJobs: report.snapshotTotals.jobsWithMetrics,
    inputHashesUnchanged: true, qualityAcceptance: report.milestones.qualityAcceptance }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arguments_ = process.argv.slice(2), values = new Map()
  for (let index = 0; index < arguments_.length; index += 2) {
    if (!['--evidence', '--output', '--supervisor'].includes(arguments_[index]) || !arguments_[index + 1]) throw new Error('Usage: node scripts/experiments/creation-run-accounting-20261111.mjs --evidence <evidence.json> [--output <new analysis directory>] [--supervisor <terminal result.json>]')
    values.set(arguments_[index], arguments_[index + 1])
  }
  if (!values.has('--evidence')) throw new Error('An explicit retained evidence.json is required; this tool never launches a run')
  console.log(JSON.stringify(await analyzeEvidence(values.get('--evidence'), values.get('--output'), { supervisorFile: values.get('--supervisor') }), null, 2))
}
