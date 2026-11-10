// Opt-in acceptance only. Reads one original candidate through the existing Job
// owner and creates one independent readonly Job in a fresh output directory.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const sha = value => createHash('sha256').update(value).digest('hex');
const write = (directory, name, value) => fs.writeFileSync(path.join(directory, name), JSON.stringify(value, null, 2) + '\n');
let state;

function filesAt(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const name = path.join(directory, entry.name);
    assert(!entry.isSymbolicLink(), 'Original evidence must not traverse symbolic links');
    return entry.isDirectory() ? filesAt(name) : [name];
  });
}

async function prepare(options) {
  assert(!state, 'This process admits only one independent review');
  const sourceDirectory = fs.realpathSync(options.sourceDirectory), directory = fs.realpathSync(options.directory);
  const relative = path.relative(sourceDirectory, directory);
  assert(relative.startsWith('..') || path.isAbsolute(relative), 'New evidence must be outside the original sample');
  const load = require('node:module').createRequire(path.join(options.runtimeRoot, 'package.json'));
  const build = load('./dist-electron/main/buildInfo.js').BUILD_INFO;
  assert.equal(build.buildId, options.expectedBuildId, 'Review must use the explicitly stamped current runtime');
  const api = load('./dist-electron/main/workbench/execution/creationWorkflow.js');
  const { DelegationJobService } = load('./dist-electron/main/workbench/delegation/DelegationJobService.js');
  const { resolveJobArtifactSource } = load('./dist-electron/core/tools/HostArtifactTools.js');
  const originalFile = path.join(sourceDirectory, 'limited-original-records.json'), originalBytes = fs.readFileSync(originalFile);
  assert.equal(sha(originalBytes), options.expectedRecordSha256, 'Original observer evidence changed');
  const records = JSON.parse(originalBytes), root = records.runs.find(run => run.runId === records.rootRunId);
  assert(root && root.status === 'partial', 'This validation retains the completed partial sample');
  const receipt = root.tools.find(tool => tool.call?.name === 'workflow.candidate' && tool.result?.data?.candidate?.id === options.candidateId);
  const candidate = api.creationCandidateValue(receipt?.result?.data?.candidate);
  const oldGate = root.tools.find(tool => tool.call?.name === 'workflow.review-gate'
    && tool.call?.input?.mode === 'review' && tool.call.input.candidate?.id === candidate.id);
  assert.equal(oldGate?.result?.data?.verdict, 'unverified'); assert.equal(oldGate.result.data.next, 'stop');
  const plan = root.tools.find(tool => tool.call?.name === 'workflow' && tool.call.input?.action === 'start'
    && tool.call.input?.preset === 'creation')?.call.input;
  const paths = candidate.scopes.map(scope => scope.path).sort();
  const unit = plan?.units?.find(unit => unit.review && JSON.stringify([...unit.paths].sort()) === JSON.stringify(paths));
  assert(unit, 'The original unit and its unmodified review intent must be available');
  const review = structuredClone(unit.review), context = { task: unit.task, design: structuredClone(plan.design) };
  const references = candidate.files.map(file => resolveJobArtifactSource(file.source));
  assert(references.every(ref => ref?.kind === 'delegation' && ref.job === references[0].job));
  const sourceJobId = references[0].job;
  const originalJobsDirectory = path.join(sourceDirectory, 'profile/workbench-v2/delegation/jobs');
  const jobFolder = path.join(originalJobsDirectory, sha(sourceJobId));
  const jobState = JSON.parse(fs.readFileSync(path.join(jobFolder, 'state.json'), 'utf8'));
  assert(jobState.status === 'ready' && jobState.terminal && jobState.executionKind === 'snapshot'
    && jobState.runId === root.runId, 'Only a settled original snapshot may be read');
  const protectedFiles = [originalFile, ...filesAt(path.join(sourceDirectory, 'profile/workbench-v2/runs')),
    ...filesAt(jobFolder)];
  const protectedDigests = protectedFiles.map(filename => ({ filename, digest: sha(fs.readFileSync(filename)) }));
  const originalJobs = new DelegationJobService({ directory: originalJobsDirectory,
    copyRootBase: path.join(sourceDirectory, 'profile/workbench-v2/delegation/copies') });
  const bytes = new Map(), verified = [];
  for (const file of candidate.files) {
    const original = await originalJobs.readArtifact(root.runId, sourceJobId, file.name);
    assert.equal(original.artifact.digest, file.digest); assert.equal(original.bytes.byteLength, file.byteLength);
    assert.equal(sha(original.bytes), file.digest);
    bytes.set(file.name, new Uint8Array(original.bytes)); verified.push({ name: file.name, digest: file.digest, byteLength: file.byteLength });
  }
  const recovered = api.recoverCreationCandidate(bytes.get('__creation_candidate.json'), candidate.files).data.candidate;
  assert.deepEqual(recovered, candidate);
  const intent = { goal: api.creationReviewGoal(candidate, review, context), sources: api.creationReviewSources(candidate, review) };
  const sources = intent.sources.map(source => {
    const file = candidate.files.find(file => file.source === source);
    return { source, name: `jobs/${sourceJobId}/${file.name}`, mimeType: file.mimeType,
      version: file.digest, bytes: bytes.get(file.name), modelRole: file.modelRole };
  });
  const settingsModule = load('./dist-electron/main/workbench/providers/executionSettingsService.js');
  const selection = structuredClone(await (await settingsModule.executionSettingsStore()).snapshot('conversation'));
  assert.equal(selection.model, 'gpt-6-luna'); assert.equal(selection.parameters?.reasoning?.effort, 'high');
  assert.equal(selection.connection.protocol, 'chatgpt-responses'); assert.equal(selection.connection.auth.kind, 'oauth');
  assert.equal(selection.connection.id, root.input.selection.connection.id, 'Reuse the original selected OAuth owner');
  const identity = { runId: 'readonly-review-' + randomUUID(), jobId: 'delegate-' + randomUUID(), taskId: 'scoped-review-' + randomUUID() };
  const facts = { purpose: 'independent-contract-fix-validation', originalWorkflowResumed: false, t1Measurement: false,
    productionRequests: 0, originalRunId: root.runId, originalRunStatus: root.status, originalGate: oldGate.result,
    sourceCandidateId: candidate.id, sourceJobId, originalRecordSha256: sha(originalBytes), newJob: identity,
    build, selection: { model: selection.model, parameters: selection.parameters,
      connection: { id: selection.connection.id, revision: selection.connection.revision, provider: selection.connection.provider,
        protocol: selection.connection.protocol, auth: { kind: selection.connection.auth.kind } } },
    filesVerified: verified.length, sourceCount: sources.length, imageCount: sources.filter(source => source.mimeType.startsWith('image/')).length,
    requestCount: 0, fetchCount: 0, status: 'prepared', preparedAt: Date.now() };
  state = { directory, load, api, candidate, review, intent, sources, selection, settingsModule, identity,
    protectedDigests, facts, started: false, finished: false };
  write(directory, 'source-verification.json', verified); write(directory, 'review-request.json', intent);
  write(directory, 'evidence.json', facts); return facts;
}

async function start() {
  assert(state && !state.started, 'The prepared review can be submitted once only');
  verifyOriginal();
  const s = state; s.started = true;
  const { ChatGPTResponsesProvider } = s.load('./dist-electron/main/workbench/providers/ChatGPTResponsesProvider.js');
  const { ReadonlyTaskRunner } = s.load('./dist-electron/main/workbench/delegation/ReadonlyTaskRunner.js');
  const { DelegationJobService } = s.load('./dist-electron/main/workbench/delegation/DelegationJobService.js');
  const actual = new ChatGPTResponsesProvider({ credentialResolver: s.settingsModule.resolveOAuthCredential,
    fetch: async (url, init) => {
      assert.equal(++s.facts.fetchCount, 1, 'No model transport retry is permitted');
      // Capture only the JSON body. Credentials/authorization headers never leave their owner.
      fs.writeFileSync(path.join(s.directory, 'provider-request.json'), String(init.body));
      write(s.directory, 'evidence.json', s.facts); return fetch(url, init);
    } });
  const provider = { async *stream(request, options) {
    assert.equal(++s.facts.requestCount, 1, 'No second model request is permitted');
    assert.deepEqual(request.selection, s.selection); assert.deepEqual(request.tools, []);
    s.facts.requestId = request.requestId; s.facts.requestStartedAt = Date.now(); write(s.directory, 'evidence.json', s.facts);
    for await (const event of actual.stream(request, { ...options, onTiming: timing => write(s.directory, 'provider-timing.json', timing) })) {
      if (['response.started', 'response.completed', 'response.failed', 'usage.reported'].includes(event.type))
        fs.appendFileSync(path.join(s.directory, 'provider-events.jsonl'), JSON.stringify({ observedAt: Date.now(), event }) + '\n');
      yield event;
    }
  } };
  s.jobs = new DelegationJobService({ directory: path.join(s.directory, 'jobs'), copyRootBase: path.join(s.directory, 'copies'),
    readonlyRunner: new ReadonlyTaskRunner({ provider, parentSelection: runId => { assert.equal(runId, s.identity.runId); return s.selection; } }) });
  s.facts.status = 'submitted'; s.facts.submittedAt = Date.now(); write(s.directory, 'evidence.json', s.facts);
  await s.jobs.startReadonly({ ...s.identity, intent: s.intent, sources: s.sources });
  return s.identity;
}

function verifyOriginal() {
  assert(state);
  for (const file of state.protectedDigests) assert.equal(sha(fs.readFileSync(file.filename)), file.digest, 'Original evidence changed: ' + file.filename);
  state.facts.originalEvidenceUnchanged = true;
  write(state.directory, 'evidence.json', state.facts); return true;
}

async function poll() {
  assert(state?.jobs, 'No submitted review Job'); const s = state;
  const snapshot = await s.jobs.status(s.identity.runId, s.identity.jobId);
  if (snapshot.terminal && !s.finished) {
    s.finished = true; s.facts.finishedAt = Date.now(); s.facts.status = 'review-settled';
    const reply = { kind: 'read', data: { snapshot } };
    s.facts.reviewGate = s.api.evaluateCreationReview({ candidate: s.candidate, review: s.review, reply, attempt: 0 });
    s.facts.job = snapshot;
    write(s.directory, 'job-snapshot.json', snapshot); write(s.directory, 'review-gate.json', s.facts.reviewGate);
    verifyOriginal();
  }
  return { terminal: snapshot.terminal, status: snapshot.status, facts: s.facts };
}

async function cancel() {
  if (state?.jobs && !state.finished) await state.jobs.cancelRun(state.identity.runId);
  if (state) verifyOriginal();
}
module.exports = { prepare, start, poll, cancel, verifyOriginal };
