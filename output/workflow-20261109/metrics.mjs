// Read-only evidence aggregation. This script does not launch an application or model.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const output = path.join(root, 'output/workflow-20261109/metrics.json');
const args = process.argv.slice(2);
const options = {};
while (args.length) {
  const flag = args.shift();
  assert(['--glx', '--glx-posterior', '--glx-review'].includes(flag) && args[0], `Unknown or incomplete option: ${flag}`);
  assert(!options[flag], `Duplicate option: ${flag}`);
  options[flag] = args.shift();
}
const absolute = p => path.resolve(root, p);
const relative = p => path.relative(root, absolute(p)).replaceAll('\\', '/');
const read = p => JSON.parse(fs.readFileSync(absolute(p), 'utf8'));
const sha = p => createHash('sha256').update(fs.readFileSync(absolute(p))).digest('hex');
const source = p => ({ path: relative(p), sha256: sha(p) });
const countBy = (items, key) => items.reduce((counts, item) => {
  const value = String(key(item) ?? 'unknown');
  counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}, {});
const unionMs = intervals => {
  let total = 0, start, end;
  for (const interval of [...intervals].sort((a, b) => a.createdAt - b.createdAt)) {
    if (start === undefined) { start = interval.createdAt; end = interval.endedAt; }
    else if (interval.createdAt <= end) end = Math.max(end, interval.endedAt);
    else { total += end - start; start = interval.createdAt; end = interval.endedAt; }
  }
  return start === undefined ? null : total + end - start;
};
const tokenFields = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'totalTokens'];
function usage(requests) {
  return Object.fromEntries(tokenFields.map(field => {
    const reported = requests.filter(q => Number.isFinite(q.usage?.[field]));
    return [field, { knownSubtotal: reported.reduce((n, q) => n + q.usage[field], 0), reportedRequests: reported.length,
      totalRequests: requests.length, coverage: requests.length ? reported.length / requests.length : null,
      complete: reported.length === requests.length }];
  }));
}
function requestTiming(requests) {
  const providerIntervals = requests.filter(q => Number.isFinite(q.timing?.provider?.startedAt)
    && Number.isFinite(q.timing?.provider?.terminalEventAt)).map(q => ({ requestId: q.requestId,
    startedAt: q.timing.provider.startedAt, endedAt: q.timing.provider.terminalEventAt }));
  return { requests: requests.length, providerTimingReported: providerIntervals.length,
    providerWallMsSum: providerIntervals.reduce((n, i) => n + i.endedAt - i.startedAt, 0),
    providerIntervals, usage: usage(requests) };
}
function runMetrics(e) {
  const runs = e.runs ?? [];
  assert.equal(new Set(runs.map(r => r.runId)).size, runs.length, 'Duplicate run snapshots would double-count costs');
  const requests = runs.flatMap(r => r.requests ?? []);
  const tools = runs.flatMap(r => r.tools ?? []);
  const intervals = runs.map(r => {
    const event = (e.events ?? []).filter(x => x.runId === r.runId && x.type === 'run.end')
      .sort((a, b) => a.time - b.time)[0];
    return { runId: r.runId, createdAt: r.createdAt, endedAt: event?.time ?? null,
      terminalStatus: event?.data?.status ?? null, eventId: event?.eventId ?? null };
  });
  const complete = intervals.every(x => Number.isFinite(x.endedAt));
  return {
    runCount: runs.length, rootRunId: e.rootRunId ?? runs[0]?.runId,
    childRunCount: runs.filter(r => r.runId !== (e.rootRunId ?? runs[0]?.runId)).length,
    recordedJobs: (e.jobs ?? []).length, intervals, terminalCoverageComplete: complete,
    wallMs: complete ? unionMs(intervals) : null,
    requests: requests.length, tools: tools.length, usage: usage(requests),
    actualModelCounts: countBy(requests, q => q.actualModel),
    requestPurposes: countBy(requests, q => q.purpose ?? 'conversation'),
    requestStates: countBy(requests, q => q.state), toolStates: countBy(tools, t => t.state),
    toolNames: countBy(tools, t => t.call?.name),
    requestFailures: requests.filter(q => q.state !== 'completed').map(q => ({ requestId: q.requestId,
      state: q.state, failure: q.failure ?? q.error ?? null, reportedUsage: !!q.usage })),
    toolFailures: tools.filter(t => t.result?.kind === 'error' || t.state === 'failed'
      || ['unknown', 'rejected'].includes(t.result?.data?.outcome)).map(t => ({ callId: t.callId,
      requestId: t.requestId, name: t.call?.name, action: t.call?.input?.action,
      receiptTime: t.receiptTime, state: t.state, result: t.result })),
    profiles: runs.map(r => ({ runId: r.runId, model: r.input?.selection?.model,
      effort: r.input?.selection?.parameters?.reasoning?.effort,
      provider: r.input?.selection?.connection?.provider, protocol: r.input?.selection?.connection?.protocol,
      authKind: r.input?.selection?.connection?.auth?.kind, nativeConcurrencyLimit: r.input?.nativeConcurrencyLimit,
      compressionModel: r.input?.compressionSelection?.model,
      compressionEffort: r.input?.compressionSelection?.parameters?.reasoning?.effort })),
    workflows: runs.filter(r => r.workflow).map(r => {
      const controls = r.tools.filter(t => t.call?.name === 'workflow');
      const controlRequestIds = new Set(controls.map(t => t.requestId));
      const statusControls = controls.filter(t => t.call.input?.action === 'status');
      const statusRequestIds = new Set(statusControls.map(t => t.requestId));
      const assigned = new Set();
      const agentPhases = r.workflow.definition.nodes.filter(n => n.kind === 'agent').map(n => {
        const state = r.workflow.nodes[n.id];
        const requests = r.requests.filter(q => Number.isFinite(q.timing?.preparationStartedAt)
          && q.timing.preparationStartedAt >= state.startedAt && q.timing.preparationStartedAt <= state.finishedAt);
        requests.forEach(q => assigned.add(q.requestId));
        return { id: n.id, startedAt: state.startedAt, finishedAt: state.finishedAt,
          elapsedMs: Number.isFinite(state.finishedAt) ? state.finishedAt - state.startedAt : null,
          ...requestTiming(requests) };
      });
      return { runId: r.runId, name: r.workflow.definition.name, status: r.workflow.status,
        revision: r.workflow.revision, nodeKinds: countBy(r.workflow.definition.nodes, n => n.kind),
        nodes: r.workflow.definition.nodes.map(n => { const state = r.workflow.nodes[n.id]; return {
          id: n.id, kind: n.kind, needs: n.needs ?? [], tool: n.call?.name, status: state?.status,
          startedAt: state?.startedAt, finishedAt: state?.finishedAt, callId: state?.callId,
          completion: n.kind === 'agent' ? (state?.messageIndex !== undefined ? 'natural-reply' : 'explicit-control') : undefined,
        }; }),
        controlCalls: controls.length, controlActions: countBy(controls, t => t.call.input?.action),
        controls: controls.map(t => ({ callId: t.callId, requestId: t.requestId, action: t.call.input?.action,
          preset: t.call.input?.preset, receiptTime: t.receiptTime, resultKind: t.result?.kind,
          currentNode: t.result?.data?.current?.id ?? null, code: t.result?.code })),
        controlEmittingRequests: controlRequestIds.size,
        controlEmittingRequestUsage: usage(r.requests.filter(q => controlRequestIds.has(q.requestId))),
        agentPhases, outsideAgentPhases: requestTiming(r.requests.filter(q => !assigned.has(q.requestId))),
        statusQueries: { calls: statusControls.length,
          ...requestTiming(r.requests.filter(q => statusRequestIds.has(q.requestId))) },
      };
    }),
  };
}
const isolationFields = ['status', 'provider', 'protocol', 'model', 'effort', 'delegationPolicy', 'compression',
  'oauth', 'credentialCopied', 'loginStarted', 'isolatedRoleOverride', 'originalRolesUnchanged',
  'originalRolesHash', 'originalProfileRevision', 'nativeConcurrencySource', 'nativeConcurrencyLimit',
  'ownerNativeConcurrencyLimit', 'verifiedAt'];
function isolation(e) {
  const listed = (e.oauthIsolation ?? []).map(item => item.path);
  if (!listed.length && fs.existsSync(e.directory)) {
    for (const d of fs.readdirSync(e.directory, { withFileTypes: true })) {
      if (d.isDirectory() && d.name.startsWith('oauth-bootstrap-')) listed.push(path.join(e.directory, d.name, 'evidence.json'));
    }
  }
  return [...new Set(listed)].map(p => {
    const evidence = read(p);
    return { source: source(p), ...Object.fromEntries(isolationFields.filter(k => k in evidence).map(k => [k, evidence[k]])) };
  });
}
function sample(id, p) {
  const e = read(p), metrics = runMetrics(e);
  assert(e.finishedAt && metrics.terminalCoverageComplete, `${id}: wait for original terminal evidence before aggregation`);
  const result = { id, source: source(p), originalHarnessStatus: e.status,
    originalRunStatuses: e.runs.map(r => r.status), configuration: e.configuration ?? e.acceptanceConfiguration,
    submittedPrompts: e.submittedPrompts, originalHarnessFailure: e.failure ?? null,
    assertionFailures: e.assertionFailures ?? [], metrics, oauthIsolation: isolation(e),
    finalAssistantText: e.runs.filter(r => r.runId === metrics.rootRunId)[0]?.messages.filter(m => m.role === 'assistant').at(-1)?.content,
    qualification: { firstQualifiedAt: e.firstQualifiedAt ?? null, observedQualificationAt: e.qualifiedAt ?? null,
      boundary: 'Only final-candidate checks were observed; exact T1 and first-qualified model cost are not measured.' } };
  if (id.startsWith('analysis')) {
    const filename = path.join(e.workspace, 'result.json'), json = read(filename);
    const reads = e.runs[0].workflow.definition.nodes.filter(n => n.kind === 'tool' && n.call.name === 'file.read' && !(n.needs?.length));
    const states = reads.map(n => e.runs[0].workflow.nodes[n.id]);
    result.business = { artifact: source(filename), result: json,
      matchedStationCount: Array.isArray(json.matchedStations) ? json.matchedStations.length : json.matchedStations,
      arithmeticConsistent: json.beforeTotal === 150 && json.afterTotal === 126 && json.reduction === 24 && json.reductionRate === 0.16,
      sourcesUnchanged: e.fixtures.every(f => sha(path.join(e.workspace, f.name)) === f.sha256),
      independentReadNodes: reads.map(n => n.id),
      readIntervalOverlapMs: Math.min(...states.map(s => s.finishedAt)) - Math.max(...states.map(s => s.startedAt)),
      graphConsumption: e.graphConsumption ?? null };
    result.wireWorkflowNames = e.runs.flatMap(r => r.messages.flatMap(m => (m.nativeResponses?.output ?? [])
      .filter(o => o.type === 'function_call' && o.name === 'workflow').map(o => {
        const input = JSON.parse(o.arguments);
        return { action: input.action, toolNodes: (input.definition?.nodes ?? []).filter(n => n.kind === 'tool')
          .map(n => ({ id: n.id, wireName: n.call.name, canonicalName: r.workflow.definition.nodes.find(c => c.id === n.id)?.call?.name ?? null })) };
      })));
  }
  if (id === 'office') {
    const r = e.runs[0], edit = r.tools.find(t => t.call.name === 'office.edit');
    result.business = { draftDirtyAfterModel: e.afterModel?.draftDirty,
      redoRestoredExactInspection: e.history?.redoRestoredExactInspection,
      explicitSave: e.saved ? { artifact: source(e.saved.path), startedAt: e.saved.startedAt,
        observedCompletedAt: e.saved.observedCompletedAt, completionBasis: e.saved.completionBasis } : null,
      cold: e.cold ? { pid: e.cold.pid, ordinaryOpen: e.cold.ordinaryOpen, privateSessionOffline: e.cold.privateSessionOffline } : null,
      editReceiptTime: edit?.receiptTime,
      editActivePhase: r.workflow.definition.nodes.find(n => { const s = r.workflow.nodes[n.id]; return edit.receiptTime >= s.startedAt && edit.receiptTime <= s.finishedAt; })?.id,
      workflowStatusCalls: r.tools.filter(t => t.call.name === 'workflow' && t.call.input.action === 'status').length };
  }
  return result;
}

const samples = [
  sample('analysis-first', 'output/workflow-product-20261109/analysis-launch-umjYcn/analysis-jdNvpd/evidence.json'),
  sample('analysis-after-alias-fix', 'output/workflow-product-20261109/analysis-launch-BvDlYH/analysis-26wetQ/evidence.json'),
  sample('office', 'output/workflow-product-20261109/office-launch-jqMQzS/office-m4lPbd/evidence.json'),
];
samples[0].interpretation = 'Original failed remains failed. The first workflow start genuinely rejected encoded tool aliases; the model recovered in the same run. The final harness failure was a field-type observer mismatch (matchedStations array of two names versus expected number 2). Core arithmetic is separately verified; this does not retroactively complete unexecuted harness assertions.';
samples[1].interpretation = 'Raw provider function arguments contain encoded file_read/file_write names; the accepted and executed graph contains canonical file.read/file.write names. The final assistant sentence claiming an external-agent prohibition was violated is a model reporting error: one original Luna run, zero jobs/child runs, and a main-run agent stage are recorded. Its exact original text is retained above.';
samples[2].interpretation = 'One wrong-path office.inspect failed and was later corrected. office.edit already completed during understand; three workflow status calls and subsequent stages remained. This proves product execution and preservation, not an efficiency improvement.';

const comparisonPath = 'output/creation-progression-20261109/comparison.json';
const reportPath = 'output/creation-progression-20261109/RESULT.md';
const report = fs.readFileSync(absolute(reportPath), 'utf8');
const historical = read(comparisonPath).rows.filter(r => r.model === 'gpt-6-luna').map(row => {
  const p = `${row.directory}/evidence.json`, e = read(p), metrics = runMetrics(e);
  assert.equal(metrics.wallMs, row.modelWallMs); assert.equal(metrics.requests, row.requests); assert.equal(metrics.tools, row.tools);
  for (const field of tokenFields) {
    assert.equal(metrics.usage[field].knownSubtotal, row.usage[field].sum);
    assert.equal(metrics.usage[field].reportedRequests, row.usage[field].reported);
  }
  const reportLabel = row.label === 'D' ? 'O' : row.label;
  const line = report.split(/\r?\n/).find(l => l.startsWith(`| ${reportLabel} |`) && l.includes(String(row.requests) + '／'));
  assert(line, `Missing historical report cost row ${reportLabel}`);
  const cells = line.split('|').slice(1, -1).map(x => x.trim());
  assert.equal(Math.round(Number(cells[1]) * 1000), metrics.wallMs);
  assert.equal(cells[2], `${metrics.requests}／${metrics.tools}`);
  const fields = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'totalTokens'];
  fields.forEach((field, i) => assert.equal(Number(cells[i + 3].replaceAll(',', '')), metrics.usage[field].knownSubtotal));
  return { label: reportLabel, comparisonLabel: row.label, tag: row.tag, source: source(p),
    comparisonAndReportMatchRaw: true, originalHarnessStatus: e.status, originalRunStatuses: row.runStatuses,
    model: row.model, effort: row.effort, businessPromptSha256: row.businessPromptSha256,
    wallMs: metrics.wallMs, requests: metrics.requests, tools: metrics.tools, usage: metrics.usage,
    requestFailures: metrics.requestFailures, guard: row.guard,
    outcome: row.label === 'D' ? 'Different open task: artifact later accepted; original partial run / failed harness retained.' : 'Three-page artifact did not meet authored-path acceptance.' };
});

const glx = options['--glx'] ? sample('glx-creation', options['--glx']) : {
  status: 'awaiting-completion-notification', durableJob: '1794238534173-aaa3f07c',
  discoverySource: 'output/execution-checkpoints/1794238534173-aaa3f07c/command.log',
  evidence: 'output/workflow-20261109/glx-creation-launch-4MRChG/creation-JREXvy/evidence.json',
  conclusion: null,
};
if (options['--glx']) {
  glx.interpretation = 'Original model run completed; save, cold open, export and entry observation are recorded. This is not authored-path or full business acceptance. Preserve task.note, project.apply and stale view.input errors; later successful operations do not remove their original receipts.';
  glx.qualification.artifactAcceptance = 'pending-independent-business-review';
  samples.push(glx);
}
let posterior = null;
if (options['--glx-posterior']) {
  assert(options['--glx'], '--glx-posterior requires its original --glx evidence');
  const p = options['--glx-posterior'], e = read(p);
  assert.equal(e.mode, 'posterior'); assert(e.finishedAt, 'Posterior is not finished');
  posterior = { source: source(p), mode: e.mode, status: e.status, originalFailure: e.failure ?? null,
    assertionFailures: e.assertionFailures ?? [], boundary: 'Zero-model posterior; inherited prior runs are not counted as new requests.' };
}
let independentReview = null;
if (options['--glx-review']) {
  assert(options['--glx'], '--glx-review requires its original --glx evidence');
  assert(!options['--glx-posterior'], 'This failed authored-path review has no executed posterior; do not attach a synthetic test');
  const p = options['--glx-review'], review = read(p), e = read(options['--glx']);
  const samePath = (a, b) => relative(a).toLowerCase() === relative(b).toLowerCase();
  assert.equal(review.schemaVersion, 1);
  assert.equal(review.verdict, 'failed', 'This batch was closed with independent business acceptance failed');
  assert(samePath(review.evidence.path, options['--glx']), 'Review refers to a different original evidence file');
  assert.equal(review.evidence.sha256, sha(options['--glx']), 'Original evidence identity changed');
  assert.equal(review.evidence.status, e.status, 'Review must preserve the original harness status');
  assert(samePath(review.html.path, e.html), 'Review refers to a different HTML artifact');
  assert(samePath(review.html.path, e.exportedHtml.path), 'Review HTML differs from the recorded export');
  assert.equal(review.html.sha256, sha(review.html.path), 'Reviewed HTML bytes changed');
  assert.equal(review.html.sha256, e.exportedHtml.sha256, 'Reviewed HTML differs from the original export receipt');
  assert.equal(review.run.runId, glx.metrics.rootRunId);
  assert.equal(review.measuredRun.requests, glx.metrics.requests);
  assert.equal(review.measuredRun.tools, glx.metrics.tools);
  assert.equal(review.measuredRun.modelWallMs, glx.metrics.wallMs);
  independentReview = { source: source(p), evidenceIdentityVerified: true, htmlIdentityVerified: true,
    originalHarnessStatus: e.status, normalizedOriginalHarnessStatus: review.originalHarnessStatus,
    verdict: review.verdict, reason: review.reason, findings: review.findings,
    visualObservation: review.visualObservation, limitations: review.limitations,
    posteriorExecuted: false, additionalModelCalls: 0 };
  glx.qualification.artifactAcceptance = review.verdict;
  glx.qualification.independentReviewSource = independentReview.source;
  glx.qualification.boundary = 'Independent business acceptance failed; no first-qualified time or first-qualified cost is established. Original model run and harness statuses remain separate.';
  glx.interpretation = `Original model run completed and harness authored-path acceptance remains pending. Independent business review failed: ${review.reason} Original errors and statuses remain unchanged; no additional model run or synthetic posterior was executed.`;
}
const totals = { samples: samples.length, modelWallMsSum: samples.reduce((n, s) => n + s.metrics.wallMs, 0),
  requests: samples.reduce((n, s) => n + s.metrics.requests, 0), tools: samples.reduce((n, s) => n + s.metrics.tools, 0),
  usage: Object.fromEntries(tokenFields.map(field => [field, {
    knownSubtotal: samples.reduce((n, s) => n + s.metrics.usage[field].knownSubtotal, 0),
    reportedRequests: samples.reduce((n, s) => n + s.metrics.usage[field].reportedRequests, 0),
    totalRequests: samples.reduce((n, s) => n + s.metrics.requests, 0),
  }])) };
if (independentReview) {
  assert.equal(totals.samples, 4, 'The closed batch must retain exactly four model samples');
  assert.equal(totals.requests, 56, 'No additional model requests belong to this closed batch');
}
const isolations = samples.flatMap(s => s.oauthIsolation);
const result = { generatedAt: new Date().toISOString(), methodology: {
  time: 'Original event.type=run.end time minus run.createdAt; tree wall time is the union of parent/child intervals. No updatedAt or observedAt substitute.',
  tokens: 'All recorded parent/child requests and retries are counted. cachedInputTokens is a subset of inputTokens; reasoningTokens is a subset of outputTokens. Missing usage remains unknown. No OAuth monetary estimate.',
  workflow: 'Requests are assigned to agent phase windows by raw timing.preparationStartedAt; phase elapsed time also includes tools and host work. Control/status-emitting request usage and provider time are the footprint of those full requests, not an estimate of causally removable overhead. Main-run agent stages share context; file-read interval overlap alone is not a speedup benchmark.',
  comparisons: 'Historical three-page business brief matches, but this round explicitly asks for workflow and changes runtime. Analysis and Office are different tasks. Single samples cannot establish generalized speed, success rate, or causal improvement.',
}, samples, totals, ownerIsolation: { records: isolations.length,
  originalRolesHashes: [...new Set(isolations.map(e => e.originalRolesHash))],
  allOriginalRolesUnchanged: isolations.length > 0 && isolations.every(e => e.originalRolesUnchanged === true),
  allCredentialCopiedFalse: isolations.length > 0 && isolations.every(e => e.credentialCopied === false),
  scope: 'Exact evidence fields are originalRolesHash/originalRolesUnchanged. They establish unchanged owner role configuration, not a hash of the entire owner directory. No credentials are copied into this summary.' },
  historical: { sources: [source(comparisonPath), source(reportPath)], rows: historical }, glx, posterior, independentReview,
  experimentDisposition: independentReview ? { modelSamplesClosed: true, additionalModelRunsPlanned: 0,
    decision: 'No paid retest, no added integrate stage, and no invented zero-action posterior.' } : null };
fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ output: relative(output), samples: samples.map(s => ({ id: s.id, status: s.originalHarnessStatus,
  seconds: s.metrics.wallMs / 1000, requests: s.metrics.requests, tools: s.metrics.tools })), totals,
  historicalVerified: historical.length, ownerIsolation: result.ownerIsolation }, null, 2));
