import type { ElectronApplication } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isCreationRemediationPolicy } from './creationRemediationPolicy20261111'

/** Opt-in evidence only. This helper never authors, repairs, exports or submits. */
export const limitedCreationObservationEnabled = () => process.env.GUOLING_LIMITED_CREATION_OBSERVER === '1'

export async function installLimitedCreationObservation(app: ElectronApplication): Promise<void> {
  if (!limitedCreationObservationEnabled()) return
  await app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const host = load('./dist-electron/main/workbench/documentHost.js').documentHost()
    const state: any = globalThis
    state.__limitedCreationObservation?.unsubscribe?.()
    const observations: any = { installedAt: Date.now(), saves: [], documentHeads: [], events: [], cursors: {} }
    const offSaves = host.subscribeSaves((fact: any) => { observations.saves.push({ ...fact, observedAt: Date.now() }) })
    const offDocuments = host.subscribeEvents((event: any) => {
      const head = event.head ?? event.snapshot
      if (!head) return
      observations.documentHeads.push({ observedAt: Date.now(), type: event.type, operationId: event.operationId,
        documentId: head.documentId, epoch: head.epoch, revision: head.revision, sequence: head.sequence,
        binding: head.binding, dirty: head.dirty, saving: head.saving, saveError: head.saveError,
        humanEditingBlocked: head.humanEditingBlocked })
    })
    observations.unsubscribe = () => { offSaves(); offDocuments() }
    state.__limitedCreationObservation = observations
  })
}

const time = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value
  : typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null
const usageFields = ['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens', 'reasoningTokens', 'totalTokens']

function providerActivity(intervals: Array<{ runId: string; startedAt: number | null; finishedAt: number | null }>, root: string) {
  const events: Array<{ at: number; root: boolean; delta: number }> = []
  let sum = 0
  for (const { runId, startedAt, finishedAt } of intervals) {
    if (startedAt === null || finishedAt === null || finishedAt < startedAt) continue
    sum += finishedAt - startedAt
    events.push({ at: startedAt, root: runId === root, delta: 1 }, { at: finishedAt, root: runId === root, delta: -1 })
  }
  // Count an interval once even if several workers overlap each other. Job
  // lifetimes and request preparation are not provider round trips.
  let previous = 0, parents = 0, children = 0, busy = 0, overlap = 0
  for (const event of events.sort((a, b) => a.at - b.at)) {
    if (parents || children) busy += event.at - previous
    if (parents && children) overlap += event.at - previous
    if (event.root) parents += event.delta
    else children += event.delta
    previous = event.at
  }
  const timed = events.length / 2, known = timed > 0 || !intervals.length
  return { timedRequests: timed, missingClockRequests: intervals.length - timed, complete: timed === intervals.length,
    observedRoundtripSumMs: known ? sum : null, observedBusyUnionMs: known ? busy : null,
    observedParentChildOverlapMs: known ? overlap : null }
}

function counts(names: string[]) {
  const grouped = new Map<string, number>()
  for (const name of names) grouped.set(name, (grouped.get(name) ?? 0) + 1)
  return Object.fromEntries(grouped)
}

/** Keep unknown counters unknown. Native Job aggregates are never counted again. */
export function limitedCreationAccounting(records: any) {
  const runs: any[] = records.runs ?? [], jobs: any[] = records.jobs ?? []
  const role = (job: any) => job?.executionKind === 'readonly' || isCreationRemediationPolicy(records.policy) && job?.frozenReview ? 'review' : job?.nativeIntent?.role === 'repair' ? 'repair'
    : job?.nativeIntent?.role === 'producer' ? 'production' : 'other'
  const requests = runs.flatMap(run => run.requests.map((request: any) => ({ ...request, owner: 'run', runId: run.runId,
    stage: run.runId === records.rootRunId ? 'coordinator' : role(jobs.find(job => job.childRunId === run.runId)) })))
  const ids = new Set(requests.map(request => request.requestId))
  for (const job of jobs.filter(job => job.executionKind === 'readonly' && job.requestId)) if (!ids.has(job.requestId)) {
    requests.push({ owner: 'readonly-job', runId: job.runId, jobId: job.jobId, requestId: job.requestId,
      stage: 'review', actualModel: job.actualModel, configuredModel: job.configuredModel, usage: job.usage,
      state: job.terminal ? job.status === 'ready' ? 'completed' : 'failed' : 'sending',
      failure: job.failure, jobCreatedAt: job.createdAt, jobUpdatedAt: job.updatedAt,
      requestBoundary: 'Original Job request identity, provider usage and frozen source references; no fabricated provider clock or reconstructed sent-payload claim.' })
    ids.add(job.requestId)
  }
  const totals = (values: any[]) => ({ requests: values.length,
    usage: Object.fromEntries(usageFields.map(field => {
      const known = values.filter(request => Number.isFinite(request.usage?.[field]))
      return [field, { knownSubtotal: !values.length ? 0 : known.length ? known.reduce((sum, request) => sum + request.usage[field], 0) : null,
        knownRequests: known.length, totalRequests: values.length, complete: known.length === values.length }]
    })),
    uncachedInputTokens: (() => {
      const known = values.filter(request => Number.isFinite(request.usage?.inputTokens) && Number.isFinite(request.usage?.cachedInputTokens)
        && request.usage.inputTokens >= request.usage.cachedInputTokens)
      return { knownSubtotal: !values.length ? 0 : known.length ? known.reduce((sum, request) => sum + request.usage.inputTokens - request.usage.cachedInputTokens, 0) : null,
        knownRequests: known.length, totalRequests: values.length, complete: known.length === values.length,
        basis: 'Derived input minus cached input only where both provider counters exist; cache/reasoning counters are subsets, never added to total.' }
    })(), missingUsageRequests: values.filter(request => !request.usage).length })
  const nodes = runs.flatMap(run => (run.workflow?.definition.nodes ?? []).map((node: any) => {
    const state = run.workflow.nodes[node.id] ?? {}, delegation = node.delegation ?? {}
    const stage = node.kind === 'worker' ? delegation.role === 'repair' ? 'repair' : 'production'
      : node.call?.name === 'delegate.readonly' ? 'review' : 'mechanical'
    return { runId: run.runId, nodeId: node.id, label: node.label, kind: node.kind, stage, tool: node.call?.name,
      needs: node.needs, declaration: node, ...state, startedAt: time(state.startedAt), finishedAt: time(state.finishedAt) }
  }))
  const unlocks: any[] = [], held = new Map<string, any>()
  for (const head of records.documentHeads ?? []) {
    const key = head.documentId + ':' + head.epoch, previous = held.get(key)
    if (previous?.humanEditingBlocked === true && head.humanEditingBlocked === false)
      unlocks.push({ documentId: head.documentId, epoch: head.epoch, revision: head.revision,
        lastObservedLockedAt: previous.observedAt, observedUnlockedAt: head.observedAt,
        basis: 'Synchronous original DocumentHost state notification; observer clock, not an invented persistence receipt.' })
    held.set(key, head)
  }
  const reviewGates = runs.flatMap(run => run.tools.filter((tool: any) => tool.call.name === 'workflow.review-gate')
    .map((tool: any) => ({ runId: run.runId, callId: tool.callId, input: tool.call.input, state: tool.state,
      receiptTime: tool.receiptTime, result: tool.result })))
  const providerIntervals = requests.map(request => ({ requestId: request.requestId, runId: request.runId, stage: request.stage,
    startedAt: time(request.timing?.provider?.fetchStartedAt), finishedAt: time(request.timing?.provider?.terminalEventAt) }))
  const tools = runs.flatMap(run => run.tools)
  const payloads = requests.flatMap(request => Number.isFinite(request.payload?.serializedBytes) ? [request.payload.serializedBytes] : [])
  return { requests, tree: totals(requests), runRequests: totals(requests.filter(request => request.owner === 'run')),
    requestPurposes: counts(requests.map(request => request.kind ?? (request.owner === 'readonly-job' ? 'readonly-job' : 'conversation'))),
    actualModels: counts(requests.flatMap(request => request.actualModel ? [request.actualModel] : [])),
    requestStates: counts(requests.map(request => request.state)),
    inputBytes: { knownSubtotal: payloads.length || !requests.length ? payloads.reduce((n, bytes) => n + bytes, 0) : null,
      knownRequests: payloads.length, totalRequests: requests.length, complete: payloads.length === requests.length },
    toolOutcomes: { tools: tools.length, errors: tools.filter(tool => tool.result?.kind === 'error').length,
      rejectedOperations: tools.filter(tool => tool.result?.kind === 'document-operation'
        && ['rejected', 'conflict', 'failed'].includes(tool.result.result?.status)).length,
      notCommitted: tools.filter(tool => tool.result?.data?.commit === 'not_committed').length,
      unknown: tools.filter(tool => tool.state === 'unknown' || tool.result?.data?.commit === 'unknown'
        || tool.result?.result?.status === 'unknown').length },
    readonlyJobs: totals(requests.filter(request => request.owner === 'readonly-job')),
    stages: Object.fromEntries(['coordinator', 'production', 'review', 'repair', 'other'].map(stage => [stage, totals(requests.filter(request => request.stage === stage))])),
    nodeIntervals: nodes, jobIntervals: jobs.map(job => ({ runId: job.runId, jobId: job.jobId, childRunId: job.childRunId,
      executionKind: job.executionKind, stage: role(job), startedAt: time(job.createdAt), finishedAt: job.terminal ? time(job.updatedAt) : null,
      status: job.status, reason: job.reason, usage: job.usage, logs: job.logs })),
    providerIntervals, providerActivity: providerActivity(providerIntervals, records.rootRunId),
    saves: records.saves ?? [], unlocks, reviewGates,
    failures: { runs: runs.filter(run => run.failure).map(run => ({ runId: run.runId, status: run.status, failure: run.failure })),
      requests: requests.filter(request => request.state === 'failed'),
      tools: runs.flatMap(run => run.tools.filter((tool: any) => tool.result?.kind === 'error' || tool.state === 'unknown')
        .map((tool: any) => ({ runId: run.runId, ...tool }))), jobs: jobs.filter(job => job.terminal && job.status !== 'ready') },
    nativeConcurrency: runs.map(run => ({ runId: run.runId, frozenLimit: run.input.nativeConcurrencyLimit })),
    boundary: 'Original run request records plus only nonduplicate readonly Job requests; no prices, inferred missing usage, fixed worker count or optimal-concurrency claim.' }
}

export async function captureLimitedCreationObservation(app: ElectronApplication, facts: any, directory: string): Promise<void> {
  if (!limitedCreationObservationEnabled() || !facts.rootRunId) return
  const policy = process.env.GUOLING_LIMITED_CREATION_CASE
  const records = await app.evaluate(async ({ app }, { rootRunId, policy }) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
    const fs = process.getBuiltinModule('node:fs').promises, path = process.getBuiltinModule('node:path')
    const service = await load('./dist-electron/main/workbench/execution/ExecutionDesktopService.js').executionDesktopService()
    const observations = (globalThis as any).__limitedCreationObservation
    if (!observations) throw new Error('Limited creation observer was not installed before model submission')
    const allRuns = await service.runs.list(), allJobs: any[] = [], readErrors: any[] = []
    const folder = path.join(app.getPath('userData'), 'workbench-v2', 'delegation', 'jobs')
    for (const name of await fs.readdir(folder).catch((error: any) => { if (error.code === 'ENOENT') return []; throw error })) {
      if (!/^[a-f0-9]{64}$/.test(name)) continue
      try { allJobs.push(JSON.parse(await fs.readFile(path.join(folder, name, 'state.json'), 'utf8'))) }
      catch (error) { readErrors.push({ name, error: String(error) }) }
    }
    const ids = new Set([rootRunId])
    for (let changed = true; changed;) {
      changed = false
      for (const run of allRuns) if (run.delegatedBy && ids.has(run.delegatedBy.runId) && !ids.has(run.runId)) { ids.add(run.runId); changed = true }
      for (const job of allJobs) if (ids.has(job.runId) && job.childRunId && !ids.has(job.childRunId)) { ids.add(job.childRunId); changed = true }
    }
    const safe = (value: any) => value && ({ model: value.model, parameters: value.parameters,
      connection: { id: value.connection.id, revision: value.connection.revision, provider: value.connection.provider,
        protocol: value.connection.protocol, auth: { kind: value.connection.auth.kind } } })
    const runs = allRuns.filter((run: any) => ids.has(run.runId)).map((run: any) => ({ ...run, input: { ...run.input,
      selection: safe(run.input.selection), compressionSelection: safe(run.input.compressionSelection), visionSelection: safe(run.input.visionSelection) } }))
    for (const conversationId of new Set(runs.map((run: any) => run.input.conversationId))) {
      for (let more = true; more;) {
        const page = await service.events.readPage({ conversationId, after: observations.cursors[conversationId as string] ?? 0, limit: 5000 })
        observations.events.push(...page.events); observations.cursors[conversationId as string] = page.cursor; more = page.hasMore
      }
    }
    const root = allRuns.find((run: any) => run.runId === rootRunId)
    const remediation = policy === 'remediation-small' || policy === 'remediation-24pages'
    const timingMarks = new Map<string, any>(), timingAttribution: any[] = [], timingTasks: any[] = []
    if (remediation) {
      const pairs = new Map(runs.map((run: any) => [JSON.stringify([run.input.conversationId, run.input.taskId]),
        { conversationId: run.input.conversationId, taskId: run.input.taskId }]))
      for (const pair of pairs.values() as Iterable<{ conversationId: string; taskId: string }>) {
        try {
          const marks = await service.events.readTiming(pair.conversationId, pair.taskId)
          let retained = 0
          for (const mark of marks) {
            const rootEntry = !mark.runId && pair.conversationId === root?.input.conversationId && pair.taskId === root?.input.taskId
            if (!ids.has(mark.runId) && !rootEntry) continue
            const key = JSON.stringify([mark.conversationId, mark.taskId, mark.markId])
            if (timingMarks.has(key)) continue
            timingMarks.set(key, mark); retained++
            timingAttribution.push({ markId: mark.markId, conversationId: mark.conversationId, taskId: mark.taskId,
              basis: rootEntry ? 'original root-task UI mark without runId' : 'original mark owned by retained run tree' })
          }
          timingTasks.push({ ...pair, source: 'ExecutionEventStore.readTiming', observedMarks: marks.length, retainedMarks: retained })
        } catch (error) { readErrors.push({ kind: 'timing', ...pair, error: String(error) }) }
      }
    }
    return { rootRunId, capturedAt: Date.now(), installedAt: observations.installedAt, runs,
      ...(remediation ? { policy, timings: [...timingMarks.values()], timingAttribution, timingTasks,
        rootRuns: allRuns.filter((run: any) => !run.delegatedBy
        && run.input.workspaceRoot === root?.input.workspaceRoot && run.createdAt >= observations.installedAt)
        .map((run: any) => ({ runId: run.runId, createdAt: run.createdAt, conversationId: run.input.conversationId,
          workspaceRoot: run.input.workspaceRoot, orchestration: run.input.orchestration,
          instruction: run.input.instruction, originalInstruction: run.input.originalInstruction })) } : {}),
      jobs: allJobs.filter(job => ids.has(job.runId)), events: observations.events.filter((event: any) => ids.has(event.runId)),
      saves: observations.saves, documentHeads: observations.documentHeads, readErrors }
  }, { rootRunId: facts.rootRunId, policy })
  const accounting = limitedCreationAccounting(records)
  const originals = join(directory, 'limited-original-records.json'), summary = join(directory, 'limited-accounting.json')
  writeFileSync(originals, JSON.stringify(records, null, 2) + '\n')
  writeFileSync(summary, JSON.stringify(accounting, null, 2) + '\n')
  facts.limitedObservation = { originals, summary, capturedAt: records.capturedAt,
    requestCount: accounting.requests.length, readonlyRequestCount: accounting.readonlyJobs.requests,
    readErrors: records.readErrors, saveEvents: accounting.saves.length, unlockEvents: accounting.unlocks.length }
  const limits = process.env.GUOLING_LIMITED_CREATION_CASE
  if (isCreationRemediationPolicy(limits)) {
    const external = accounting.nodeIntervals.some(node => node.declaration.executor?.kind === 'acp')
      || records.jobs.some((job: any) => ['acp', 'codex'].includes(job.executionKind))
    if (external) throw new Error('Remediation case selected an external agent; original evidence retained')
    const checks = accounting.nodeIntervals.filter(node => node.tool === 'workflow.candidate')
      .map(node => node.declaration.call.input)
    if (checks.some(input => (input?.review?.maxRepairs ?? 1) > 1 || (input?.requirements?.maxRepairs ?? 1) > 1))
      throw new Error('Remediation case declared more than one local blocking repair round')
    facts.limitedObservation.policy = { name: limits, independentNecessaryChecks: 'allowed and measured',
      maximumLocalRepairs: 1, fixedUnitCount: false, forcedWholeTreeModel: false,
      rootRuns: records.rootRuns, fullTreeRequests: accounting.requests.length }
    facts.limitedObservation.timings = { marks: records.timings?.length ?? 0, tasks: records.timingTasks,
      source: 'original independent TimingTrace via ExecutionEventStore.readTiming; not inferred from ordinary events' }
  }
  if (['small', '24pages'].includes(limits ?? '')) {
    const production = accounting.nodeIntervals.filter(node => node.kind === 'worker' && node.stage === 'production')
    const external = production.filter(node => node.declaration.executor?.kind === 'acp')
    if (external.length || records.jobs.some((job: any) => ['acp', 'codex'].includes(job.executionKind)))
      throw new Error('Limited creation case selected an external agent; original evidence retained and original run will stop')
    const checks = accounting.nodeIntervals.filter(node => node.tool === 'workflow.candidate')
      .map(node => node.declaration.call.input?.review).filter(Boolean)
    if (checks.some(review => (review.maxRepairs ?? 1) > 1)) throw new Error('Limited creation declared more than one blocking repair round')
    const reviewedProduction = accounting.nodeIntervals.filter(node => node.tool === 'workflow.candidate'
      && node.declaration.call.input?.review && production.some(producer => producer.runId === node.runId
        && producer.nodeId === node.declaration.call.input.producer))
    if (limits === 'small' && reviewedProduction.length > 1) throw new Error('Small case requires only one representative independent review, not per-unit model review')
    if (limits === '24pages' && checks.length) throw new Error('24-page ordinary draft adds undeclared model review; original work retained')
  }
}
