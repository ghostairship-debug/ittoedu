// Evidence-only accounting. No application/provider imports, network, or child processes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const base = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(base, '../..');
const relative = filename => path.relative(root, filename).replaceAll('\\', '/');
const number = value => Number.isFinite(value) && value >= 0 ? value : null;
const fields = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'totalTokens'];
const efforts = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const effort = value => efforts.has(value) ? value : null;
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_.:/-]{1,180}$/.test(value) ? value : null;
const sources = [], readIssues = [], sourceSnapshots = new Map();
function load(filename, optional = false) {
  if (optional && !fs.existsSync(filename)) return null;
  try {
    const before = fs.statSync(filename);
    const bytes = fs.readFileSync(filename), data = JSON.parse(bytes.toString('utf8'));
    const after = fs.statSync(filename), origin = relative(filename);
    const snapshot = { path: origin, sha256: createHash('sha256').update(bytes).digest('hex'),
      mtimeMs: before.mtimeMs, changedWhileReading: before.mtimeMs !== after.mtimeMs || before.size !== after.size };
    sources.push(snapshot); sourceSnapshots.set(origin, snapshot);
    if (snapshot.changedWhileReading) readIssues.push({ path: origin, issue: 'snapshot-changed-while-reading' });
    return data;
  } catch {
    readIssues.push({ path: relative(filename), issue: 'missing-or-in-progress-json-snapshot' });
    return null;
  }
}
const directories = directory => fs.readdirSync(directory, { withFileTypes: true })
  .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
const count = (values, selector) => values.reduce((out, value) => {
  const key = selector(value) ?? 'unknown'; out[key] = (out[key] ?? 0) + 1; return out;
}, Object.create(null));
function tokenTotals(requests) {
  return Object.fromEntries(fields.map(field => {
    const known = requests.filter(request => request.usage[field] !== null);
    return [field, { knownSubtotal: known.length || !requests.length
      ? known.reduce((sum, request) => sum + request.usage[field], 0) : null,
      reportedRequests: known.length, totalRequests: requests.length,
      missingRequests: requests.length - known.length,
      coverage: requests.length ? known.length / requests.length : null,
      fullyKnown: known.length === requests.length }];
  }));
}
function intervalUnion(intervals) {
  let total = 0, from, until;
  for (const item of [...intervals].sort((a, b) => a.createdAt - b.createdAt)) {
    if (from === undefined) { from = item.createdAt; until = item.endedAt; }
    else if (item.createdAt <= until) until = Math.max(until, item.endedAt);
    else { total += until - from; from = item.createdAt; until = item.endedAt; }
  }
  return from === undefined ? null : total + until - from;
}
function effortEcho(request, run) {
  const message = run.messages?.[request.assistantMessageIndex];
  const envelopes = [['request.nativeResponses', request.nativeResponses], ['request.nativeResponse', request.nativeResponse],
    ['assistant.nativeResponses', message?.nativeResponses], ['assistant.nativeResponse', message?.nativeResponse]];
  for (const [source, envelope] of envelopes) {
    const value = effort(envelope?.reasoning?.effort);
    if (value !== null) return { value, source };
  }
  for (const [source, envelope] of [['record.nativeResponses', run.nativeResponses], ['record.nativeResponse', run.nativeResponse]]) {
    if (request.responseId && (envelope?.responseId === request.responseId || envelope?.id === request.responseId)) {
      const value = effort(envelope?.reasoning?.effort);
      if (value !== null) return { value, source };
    }
  }
  return { value: null, source: null };
}
function requestRow(request, run) {
  const provider = request.timing?.provider ?? {};
  const dispatched = number(provider.fetchStartedAt) !== null || number(provider.headersReceivedAt) !== null
    || Boolean(request.responseId) || fields.some(field => number(request.usage?.[field]) !== null);
  const kind = request.kind ?? 'conversation';
  const selected = kind === 'context-summary' ? run.input?.compressionSelection
    : kind === 'visual-analysis' ? run.input?.visionSelection : kind === 'conversation' ? run.input?.selection : null;
  const echo = effortEcho(request, run);
  return { key: `${run.runId}:${request.requestId}`, runId: run.runId, requestId: request.requestId,
    providerDispatched: dispatched, state: identifier(request.state), kind: identifier(kind),
    requestedModel: identifier(request.selection?.model ?? selected?.model), requestedReasoningEffort: effort(selected?.parameters?.reasoning?.effort
      ?? selected?.parameters?.reasoning_effort), actualModel: identifier(request.actualModel),
    responseReasoningEffort: echo.value, responseReasoningEffortSource: echo.source,
    preparationStartedAt: number(request.timing?.preparationStartedAt),
    fetchStartedAt: number(provider.fetchStartedAt), providerStartedAt: number(provider.startedAt),
    providerTerminalAt: number(provider.terminalEventAt), payloadBytes: number(request.payload?.serializedBytes),
    usage: Object.fromEntries(fields.map(field => [field, number(request.usage?.[field])])),
    failure: request.failure || request.error || request.state === 'failed' ? {
      code: identifier(request.failure?.code ?? request.error?.code), kind: identifier(request.failure?.kind),
      outcome: identifier(request.failure?.outcome), transportPhase: identifier(request.failure?.transport?.phase) } : null };
}
function toolRow(tool, run) {
  const operation = tool.result?.data?.operation;
  const outcome = tool.result?.data?.outcome ?? operation?.status;
  return { key: `${run.runId}:${tool.callId}`, runId: run.runId, callId: tool.callId,
    requestId: tool.requestId ?? null, name: identifier(tool.call?.name), state: identifier(tool.state),
    receiptTime: number(tool.receiptTime), resultKind: identifier(tool.result?.kind),
    outcome: identifier(outcome), errorCode: identifier(tool.result?.code),
    failed: tool.result?.kind === 'error' || tool.state === 'failed' || ['failed', 'rejected', 'unknown'].includes(outcome),
    workflowAction: tool.call?.name === 'workflow' ? identifier(tool.call.input?.action) : null };
}
function requestSummary(requests) {
  const timed = requests.filter(q => q.providerStartedAt !== null && q.providerTerminalAt !== null);
  return { requests: requests.length, requestStates: count(requests, q => q.state), usage: tokenTotals(requests),
    requestKinds: count(requests, q => q.kind), requestedModels: count(requests, q => q.requestedModel),
    actualModels: count(requests, q => q.actualModel), requestedEfforts: count(requests, q => q.requestedReasoningEffort),
    responseEffortEchoes: count(requests, q => q.responseReasoningEffort),
    providerTimingReported: timed.length,
    providerWallMsKnownSubtotal: timed.length || !requests.length
      ? timed.reduce((sum, q) => sum + q.providerTerminalAt - q.providerStartedAt, 0) : null };
}
const isolationKeys = ['status', 'provider', 'protocol', 'model', 'effort', 'oauth', 'credentialCopied',
  'isolatedRoleOverride', 'originalRolesUnchanged', 'originalRolesHash', 'verifiedAt', 'nativeConcurrencyLimit'];
const samples = [], allRequests = new Map(), allTools = new Map(), allAttempts = new Map();
for (const launchName of directories(base).filter(name => /^explicit-.+-creation-.+$/.test(name))) {
  const launchDirectory = path.join(base, launchName), launch = load(path.join(launchDirectory, 'launch.json'));
  const finished = load(path.join(launchDirectory, 'finished.json'), true);
  const caseNames = directories(launchDirectory).filter(name => name.startsWith('creation-'));
  for (const caseName of caseNames.length ? caseNames : [null]) {
    const directory = caseName ? path.join(launchDirectory, caseName) : launchDirectory;
    const evidence = caseName ? load(path.join(directory, 'evidence.json')) : null;
    const runMap = new Map(), duplicateVersions = [];
    const addRun = (run, origin) => {
      if (!run?.runId) return;
      const prior = runMap.get(run.runId), mtimeMs = sourceSnapshots.get(origin)?.mtimeMs ?? 0;
      const sameVersion = prior && (run.version ?? 0) === (prior.run.version ?? 0);
      const moreRequests = prior && (run.requests?.length ?? 0) > (prior.run.requests?.length ?? 0);
      const sameRequests = prior && (run.requests?.length ?? 0) === (prior.run.requests?.length ?? 0);
      const replace = !prior || (run.version ?? 0) > (prior.run.version ?? 0)
        || sameVersion && (moreRequests || sameRequests && mtimeMs > prior.mtimeMs);
      if (prior) duplicateVersions.push({ runId: run.runId, versions: [prior.run.version ?? null, run.version ?? null],
        sources: [prior.origin, origin], mtimeMs: [prior.mtimeMs, mtimeMs], selectedSource: replace ? origin : prior.origin });
      if (replace) runMap.set(run.runId, { run, origin, mtimeMs });
    };
    for (const run of evidence?.runs ?? []) addRun(run, relative(path.join(directory, 'evidence.json')));
    if (caseName) for (const filename of fs.readdirSync(directory).filter(name => /^run-.+\.json$/.test(name)).sort())
      addRun(load(path.join(directory, filename)), relative(path.join(directory, filename)));
    const entries = [...runMap.values()], runs = entries.map(entry => entry.run), events = evidence?.events ?? [];
    const expectedIds = new Set([evidence?.rootRunId, ...runs.map(run => run.runId),
      ...(evidence?.jobs ?? []).map(job => job.childRunId), ...events.map(event => event.runId)].filter(Boolean));
    const missingRunIds = [...expectedIds].filter(id => !runMap.has(id));
    const requests = [], attempts = [], tools = [], phases = [], runSummaries = [];
    const intervals = runs.map(run => {
      const terminal = events.filter(event => event.runId === run.runId && event.type === 'run.end' && number(event.time) !== null)
        .sort((a, b) => a.time - b.time)[0];
      return { runId: run.runId, createdAt: number(run.createdAt), endedAt: terminal?.time ?? null,
        terminalStatus: identifier(terminal?.data?.status), terminalEventId: terminal?.eventId ?? null };
    });
    for (const { run, origin } of entries) {
      const rows = (run.requests ?? []).map(request => requestRow(request, run));
      const actual = rows.filter(row => row.providerDispatched), local = rows.filter(row => !row.providerDispatched);
      const toolRows = (run.tools ?? []).map(tool => toolRow(tool, run));
      requests.push(...actual); attempts.push(...local); tools.push(...toolRows);
      const assigned = new Set();
      for (const node of run.workflow?.definition?.nodes ?? []) {
        const state = run.workflow.nodes?.[node.id] ?? {}, start = number(state.startedAt), end = number(state.finishedAt);
        const phaseRequests = node.kind === 'agent' && start !== null ? actual.filter(q => q.preparationStartedAt !== null
          && q.preparationStartedAt >= start && (end === null || q.preparationStartedAt <= end)) : [];
        phaseRequests.forEach(q => assigned.add(q.key));
        const phaseTools = node.kind === 'tool' ? toolRows.filter(t => t.callId === state.callId)
          : start === null ? [] : toolRows.filter(t => t.receiptTime !== null && t.receiptTime >= start && (end === null || t.receiptTime <= end));
        phases.push({ runId: run.runId, workflowRevision: run.workflow.revision, id: node.id, kind: node.kind,
          needs: node.needs ?? [], status: state.status ?? 'pending', startedAt: start, finishedAt: end,
          elapsedMs: start !== null && end !== null ? end - start : null,
          ...requestSummary(phaseRequests), toolsWithReceipts: phaseTools.length,
          toolNames: count(phaseTools, t => t.name), failedTools: phaseTools.filter(t => t.failed).length,
          firstRequestPayloadBytes: phaseRequests[0]?.payloadBytes ?? null });
      }
      runSummaries.push({ runId: run.runId, source: origin, version: run.version ?? null, status: run.status,
        parentRunId: run.delegatedBy?.runId ?? null, parentJobId: run.delegatedBy?.jobId ?? null,
        requestedModel: identifier(run.input?.selection?.model),
        requestedReasoningEffort: effort(run.input?.selection?.parameters?.reasoning?.effort
          ?? run.input?.selection?.parameters?.reasoning_effort),
        protocol: identifier(run.input?.selection?.connection?.protocol), authKind: identifier(run.input?.selection?.connection?.auth?.kind),
        ...requestSummary(actual), localOrNotYetDispatchedAttempts: local.length, tools: toolRows.length,
        outsideAgentPhases: requestSummary(actual.filter(q => !assigned.has(q.key))) });
    }
    const uniqueRequests = [...new Map(requests.map(row => [row.key, row])).values()];
    const uniqueTools = [...new Map(tools.map(row => [row.key, row])).values()];
    uniqueRequests.forEach(row => allRequests.set(row.key, row)); uniqueTools.forEach(row => allTools.set(row.key, row));
    attempts.forEach(row => allAttempts.set(row.key, row));
    const isolation = caseName ? directories(directory).filter(name => name.startsWith('oauth-bootstrap-')).map(name => {
      const filename = path.join(directory, name, 'evidence.json'), raw = load(filename);
      return { source: relative(filename), ...Object.fromEntries(isolationKeys.filter(key => raw && key in raw).map(key => [key, raw[key]])) };
    }) : [];
    const completeIntervals = intervals.filter(i => i.createdAt !== null && i.endedAt !== null);
    const nativeJobs = (evidence?.jobs ?? []).map(job => ({ jobId: job.jobId, runId: job.runId ?? null,
      childRunId: job.childRunId ?? null, status: job.status ?? job.state ?? null,
      terminal: typeof job.terminal === 'boolean' ? job.terminal : null,
      executionStarted: typeof job.executionStarted === 'boolean' ? job.executionStarted : null,
      childIdentity: job.childRunId ? 'recorded' : job.terminal === true && job.executionStarted === false
        ? 'proven-not-started' : 'unresolved' }));
    const unresolvedNativeJobs = nativeJobs.filter(job => job.childIdentity === 'unresolved');
    const timingComplete = intervals.length > 0 && completeIntervals.length === intervals.length
      && missingRunIds.length === 0 && unresolvedNativeJobs.length === 0;
    samples.push({ id: caseName ? `${launchName}/${caseName}` : launchName,
      status: timingComplete ? 'complete' : 'pending', harnessSettled: Boolean(evidence?.finishedAt),
      independentQualityStatus: null,
      originalHarnessStatus: evidence?.status ?? null, harnessFailurePresent: Boolean(evidence?.failure),
      originalRunStatuses: count(runs, run => run.status), launchExitCode: finished?.exitCode ?? null,
      launchModel: identifier(launch?.model), launchEffort: effort(launch?.effort), nativeConcurrency: launch?.nativeConcurrency ?? null,
      buildId: launch?.buildInfo?.buildId ?? null, caseSha256: launch?.caseSha256 ?? null,
      promptSha256: evidence?.promptSha256 ?? launch?.case?.fullPromptSha256 ?? null,
      businessPromptSha256: evidence?.businessPromptSha256 ?? null,
      rootRunId: evidence?.rootRunId ?? null, runCount: runs.length,
      childRunCount: runs.filter(run => run.runId !== evidence?.rootRunId).length, missingRunIds, nativeJobs,
      unresolvedNativeJobs,
      snapshotVersionsDeduplicated: duplicateVersions, timing: { basis: 'original run.end events', intervals,
        complete: timingComplete, wallMs: timingComplete ? intervalUnion(intervals) : null,
        endedRunIntervalsKnownUnionMs: intervalUnion(completeIntervals) },
      ...requestSummary(uniqueRequests), tools: uniqueTools.length, toolNames: count(uniqueTools, t => t.name),
      workflowControlActions: count(uniqueTools.filter(t => t.workflowAction), t => t.workflowAction),
      failures: { requests: uniqueRequests.filter(q => q.failure || q.state === 'failed').map(q => ({
        runId: q.runId, requestId: q.requestId, state: q.state, ...q.failure })),
        tools: uniqueTools.filter(t => t.failed), localOrNotYetDispatchedAttempts: attempts },
      ownerRolesUnchanged: isolation.some(item => item.originalRolesUnchanged === false) ? false
        : isolation.length && isolation.every(item => item.verifiedAt && item.originalRolesUnchanged === true) ? true : null,
      oauthIsolation: isolation, runs: runSummaries, phases, requestLedger: uniqueRequests });
  }
}
for (const key of allRequests.keys()) allAttempts.delete(key);
const requests = [...allRequests.values()], tools = [...allTools.values()];
const allEnded = samples.length > 0 && samples.every(sample => sample.timing.complete);
const completed = samples.filter(sample => sample.timing.complete);
const result = { schemaVersion: 1, generatedAt: new Date().toISOString(), scope: relative(base),
  scanPattern: 'explicit-*-creation-* only; earlier workflow-20261109 metrics are not read or changed',
  methodology: {
    time: 'Original run.end.time only. Parent/child wall time is the union of their recorded intervals. Missing ends remain null/pending; updatedAt is never an endpoint.',
    requests: 'Deduplicate runId/requestId. Count observed provider dispatch (fetch/headers/responseId/usage); local or not-yet-dispatched attempts remain separately listed. HTTP/transport failures remain counted if dispatched.',
    tokens: 'Known subtotals include only reported usage. Missing usage is unknown, not zero; cached input and reasoning output are subsets. No monetary estimate.',
    identity: 'Request kind selects frozen main, compression or vision selection. actualModel comes from request evidence. Provider reasoning.effort echo is separate and remains unknown if absent. Acceptance does not prove internal compute.',
    phases: 'Requests use preparationStartedAt in actual phase windows; tool counts use receipts. In-progress nodes have null elapsedMs. Main agent stages do not imply isolated histories.',
    privacy: 'Allowlisted metrics only: no messages, prompt/provider bodies, native output, encrypted reasoning or credentials.',
    completeness: 'Sources are read once without waiting. Same-version/same-length run snapshots prefer later source mtime. Concurrently changed or missing snapshots are reported. Missing child identities block timing completeness unless a terminal job explicitly proves executionStarted=false.',
    outcome: 'Sample complete means accounting has original end events for every observed run; partial/failed/stopped runs and failed harnesses retain full costs. Independent work quality is not inferred.',
  }, samples, totals: { samples: samples.length, pendingSamples: samples.filter(s => s.status === 'pending').length,
    ...requestSummary(requests), tools: tools.length, localOrNotYetDispatchedAttempts: allAttempts.size,
    allSampleWallMsSum: allEnded ? samples.reduce((sum, sample) => sum + sample.timing.wallMs, 0) : null,
    endedSampleWallMsKnownSubtotal: completed.length ? completed.reduce((sum, sample) => sum + sample.timing.wallMs, 0) : null,
    ownerRolesUnchanged: samples.some(s => s.ownerRolesUnchanged === false) ? false
      : samples.length && samples.every(s => s.ownerRolesUnchanged === true) ? true : null },
  readIssues, sources };
fs.writeFileSync(path.join(base, 'metrics.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ output: relative(path.join(base, 'metrics.json')), samples: samples.map(s => ({
  id: s.id, status: s.status, harness: s.originalHarnessStatus, requests: s.requests, tools: s.tools,
  wallMs: s.timing.wallMs, requestedEffort: s.launchEffort, actualModels: s.actualModels,
  responseEffortEchoes: s.responseEffortEchoes, ownerRolesUnchanged: s.ownerRolesUnchanged })),
  totals: result.totals, readIssues }, null, 2));
