// Zero-model fixed-input acceptance. The local judge is deterministic; snapshot
// Jobs, frozen Published pixels/actions, original receipts and delivery gates are real.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const sha = value => createHash('sha256').update(value).digest('hex');
const write = (directory, name, value) => fs.writeFileSync(path.join(directory, name), JSON.stringify(value, null, 2) + '\n');
let state;

async function prepare(options) {
  assert(!state, 'One fixed-input acceptance per process');
  const load = require('node:module').createRequire(path.join(options.runtimeRoot, 'package.json'));
  const build = load('./dist-electron/main/buildInfo.js').BUILD_INFO;
  assert.equal(build.buildId, options.expectedBuildId);
  const api = load('./dist-electron/main/workbench/execution/creationWorkflow.js');
  const { DelegationJobService } = load('./dist-electron/main/workbench/delegation/DelegationJobService.js');
  const { ComponentProjectFileCoordinator } = load('./dist-electron/core/projectFiles/componentPlatform/coordinator.js');
  const { CourseV10Driver } = load('./dist-electron/core/drivers/CourseV10Driver.js');
  const { delegationArtifactSource, resolveJobArtifactSource } = load('./dist-electron/core/tools/HostArtifactTools.js');
  const { ObservationImageStore } = load('./dist-electron/main/workbench/observation/ObservationImageStore.js');
  const { ViewObservationDesktopService } = load('./dist-electron/main/workbench/observation/ViewObservationDesktopService.js');
  const { ViewObservationService } = load('./dist-electron/main/workbench/observation/ViewObservationService.js');
  const { HtmlActionService } = load('./dist-electron/main/workbench/observation/HtmlActionService.js');
  const { HtmlActionDesktopPort } = load('./dist-electron/main/workbench/observation/HtmlActionDesktopPort.js');
  const originalRoot = path.join(options.runtimeRoot, 'output/limited-creation-20261110-v2/24pages-YGQsyF/creation-X5e7nm');
  const originals = [path.join(originalRoot, 'limited-original-records.json'), path.join(originalRoot, 'workspace/雨水与海绵校园24页.glx')];
  const originalBytes = originals.map(filename => fs.readFileSync(filename));
  assert.equal(sha(originalBytes[0]), '6d3933cf967a466f9bc9b4e7696d8477a04e8bc2826db2eea7e8647164fe862a');
  assert.equal(sha(originalBytes[1]), '723d6fdeed462b60f07b95858eecfbeab5cc957ef0922ec6dae61aa77c35e3ff');
  const copiedGlx = path.join(options.directory, 'original-24pages.glx');
  fs.writeFileSync(copiedGlx, originalBytes[1], { flag: 'wx' });
  const model = new CourseV10Driver().load(fs.readFileSync(copiedGlx));
  const records = JSON.parse(originalBytes[0]);
  const calls = records.runs.flatMap(run => run.tools).filter(tool => tool.call.name === 'workflow.candidate' && tool.result?.data?.candidate);
  assert.equal(calls.length, 5);
  const parentRunId = 'necessary-original-' + randomUUID();
  const locations = { directory: path.join(options.directory, 'jobs'), copyRootBase: path.join(options.directory, 'copies') };
  fs.mkdirSync(path.join(options.directory, 'images'), { recursive: true });
  const jobs = new DelegationJobService(locations), images = new ObservationImageStore(path.join(options.directory, 'images'));
  let forbiddenLiveReads = 0;
  const noLive = async () => { forbiddenLiveReads++; throw new Error('Fixed candidate must not read a live document'); };
  const desktop = new ViewObservationDesktopService({ rendererEntryUrl: options.rendererEntryUrl, snapshot: noLive, currentIdentity: noLive });
  const actions = new HtmlActionService({ preview: { automationContext: noLive, automationContextForDocument: noLive },
    frames: new HtmlActionDesktopPort(), published: desktop, images });
  const views = new ViewObservationService({ snapshot: noLive, currentIdentity: noLive, captureLive: noLive,
    images, captureIsolated: desktop.captureIsolated,
    observeInteractive: input => actions.observePublished(input.runId, { ...input, identity: { ...input.identity, projectId: input.projectId } }) });
  state = { ...options, load, api, DelegationJobService, ComponentProjectFileCoordinator, CourseV10Driver,
    delegationArtifactSource, resolveJobArtifactSource, originals, originalBytes, model, calls, parentRunId, locations,
    jobs, images, desktop, actions, views, runs: new Set([parentRunId]), captures: [], forbiddenLiveReads: () => forbiddenLiveReads,
    facts: { build, originalGlxSha256: sha(originalBytes[1]), originalRecordSha256: sha(originalBytes[0]),
      modelRequests: 0, originalWorkflowResumed: false, judge: 'deterministic fixed expectation; no semantic model judgment',
      actualServices: ['captureCreationCandidate', 'DelegationJobService', 'ViewObservationService', 'ViewObservationDesktopService',
        'HtmlActionService', 'HtmlActionDesktopPort', 'evaluateCreationReview', 'validateCreationDelivery'], cases: [] } };
  write(options.directory, 'evidence.json', state.facts);
  return state.facts;
}

async function waitReady(jobs, runId, jobId) {
  let snapshot = await jobs.wait(runId, jobId, 10000);
  while (!snapshot.terminal) snapshot = await jobs.wait(runId, jobId, 10000);
  await jobs.active.get(jobId)?.work;
  snapshot = await jobs.status(runId, jobId);
  assert.equal(snapshot.status, 'ready', snapshot.reason || 'Job did not become ready');
  return snapshot;
}

function originalPage(number) {
  const s = state, locationId = s.model.project.rootIds[number - 1];
  const call = s.calls.find(value => value.result.data.candidate.scopes.some(scope => scope.target.container.surfaceId === locationId));
  assert(call);
  const prior = call.result.data.candidate.scopes.find(scope => scope.target.container.surfaceId === locationId);
  const snapshot = { documentId: prior.documentId, epoch: prior.epoch, revision: s.model.project.revision,
    model: structuredClone(s.model), binding: { kind: 'untitled', suggestedName: 'original-24pages.glx' },
    dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 };
  const coordinator = new s.ComponentProjectFileCoordinator({ document: async () => snapshot,
    scope: () => ({ kind: 'surfaces', surfaces: [{ surfaceId: locationId }] }),
    apply: async () => { throw new Error('Read-only fixed sample'); }, source: async () => { throw new Error('No live source reads'); } });
  return { call, prior, locationId, snapshot,
    prepareTarget: target => coordinator.prepareTaskTargetInputs(s.parentRunId, target, undefined, [], true) };
}

async function captured(number, requirements, review) {
  const s = state, page = originalPage(number), jobId = 'delegate-necessary-' + randomUUID();
  let observation;
  const output = await s.api.captureCreationCandidate({ ...page.call.call.input, paths: [page.prior.path], requirements, ...(review ? { review } : {}) }, {
    prepareTarget: page.prepareTarget,
    evidence: async (scopes, checks) => {
      if (!checks.includes('visual')) return { sources: [], evidence: [] };
      const scope = scopes[0];
      observation = await s.views.observeFrozen({ runId: s.parentRunId, requestId: jobId, snapshot: page.snapshot, locationId: page.locationId });
      const image = await s.views.readResource({ runId: s.parentRunId, resourceId: observation.image.resourceId });
      const name = '__necessary_page_' + number + '.png';
      fs.writeFileSync(path.join(s.directory, 'page-' + number + '.png'), image.bytes);
      return { sources: [{ source: 'frozen-observation:' + jobId, name, mimeType: image.mimeType, bytes: image.bytes,
        version: 'sha256:' + sha(image.bytes), modelRole: 'asset' }],
        evidence: [{ kind: 'visual', scope: scope.path, scopeVersion: scope.version, file: name }],
        observations: [{ scope: scope.path, observation }] };
    },
    seal: async sources => {
      await s.jobs.startSnapshot({ runId: s.parentRunId, jobId, taskId: jobId, sources });
      const status = await waitReady(s.jobs, s.parentRunId, jobId);
      return status.artifacts.map(file => ({ ...file, source: s.delegationArtifactSource(jobId, file.name) }));
    },
  });
  const candidate = output.data.candidate, cold = new s.DelegationJobService(s.locations);
  const manifest = await cold.readArtifact(s.parentRunId, jobId, '__creation_candidate.json');
  assert.deepEqual(s.api.recoverCreationCandidate(manifest.bytes, candidate.files).data.candidate, candidate);
  const result = { ...page, output, candidate, jobId, observation };
  s.captures.push(result);
  return result;
}

async function delivery(capture, gate) {
  const s = state;
  try {
    const output = await s.api.validateCreationDelivery({ project: capture.candidate.project,
      units: [{ name: 'fixed-original', attempts: [{ candidate: 'candidate', check: 'check' }] }] }, {
      status: () => 'succeeded', output: node => node === 'candidate' ? capture.output : gate,
      currentScopes: input => s.api.currentCreationScopes(input, capture.prepareTarget),
    });
    return { blocked: false, output };
  } catch (error) { return { blocked: true, code: error.code, reason: error.message }; }
}

async function necessaryCases() {
  const s = state;
  const cases = [
    { page: 6, conditions: [
      { id: 'p6-visible-water-cycle', kind: 'visible-text', text: '河湖水蒸发，水汽凝结成云，再次降水。', description: '末张卡片的必要水循环正文应完整可见。' },
      { id: 'p6-author-directory', kind: 'author-navigation', actions: ['directory'], description: '作者应提供目录入口，宿主导航不能代替。' },
    ] },
    { page: 16, conditions: [{ id: 'p16-visible-class-task', kind: 'visible-text',
      text: '为校园一处积水点提出两项调查，再说明你会考虑哪种设施、为什么，以及还要怎样安全排水。', description: '最终课堂任务应完整可见。' }] },
    { page: 19, conditions: [{ id: 'p19-native-title', kind: 'native-text', text: '19｜方案比较：成本、径流与预算', description: '标题须为可直接编辑的原生文字。' }] },
    { page: 22, conditions: [{ id: 'p22-native-title', kind: 'native-text', text: '22｜设计一项校园改造建议', description: '标题须为可直接编辑的原生文字。' }] },
  ];
  for (const item of cases) {
    const requirements = { criteria: '固定原样本：必要正文完整可见，标题可原生编辑，指定作者导航可用。', checks: [], maxRepairs: 0, conditions: item.conditions };
    const capture = await captured(item.page, requirements);
    // The original producer omitted review/capability declarations. Host requirements still apply.
    const gate = s.api.evaluateCreationReview({ candidate: capture.candidate, reply: undefined,
      review: { criteria: requirements.criteria, checks: [], maxRepairs: 0 }, attempt: 0 });
    const row = { page: item.page, originalProducerDeclaredReview: !!capture.call.call.input.review,
      originalProductionReceipt: capture.call.call.input.production, candidateId: capture.candidate.id, jobId: capture.jobId,
      necessary: capture.candidate.necessary, observation: capture.observation, gate, delivery: await delivery(capture, gate), coldRecovery: true };
    s.facts.cases.push(row);
    write(s.directory, 'page-' + item.page + '-gate.json', row); write(s.directory, 'evidence.json', s.facts);
  }
  return s.facts.cases;
}

async function richTextCase() {
  const s = state;
  const { createBlankCourseProjectV10 } = s.load('./dist-electron/core/course/createCourseProjectV10.js');
  const { componentProjectFiles } = s.load('./dist-electron/core/projectFiles/componentPlatform/projection.js');
  const { evaluateNecessaryConditions } = s.load('./dist-electron/main/workbench/execution/creationRequirements.js');
  const project = createBlankCourseProjectV10('独立富文本可见范围验证');
  const locationId = project.rootIds[0], originalPageId = s.model.project.rootIds[21];
  const originalProgram = s.model.project.instances[s.model.project.instances[originalPageId].childIds[0]];
  project.definitions[originalProgram.definitionId] = structuredClone(s.model.project.definitions[originalProgram.definitionId]);
  project.instances['tiny-rich-program'] = { ...structuredClone(originalProgram), id: 'tiny-rich-program', name: '独立富文本片段',
    data: { html: '<style>html,body{margin:0;padding:0}</style><div style="position:relative;width:240px;height:72px;overflow:hidden;font:20px Arial;margin:0"><p style="margin:0">完整<strong>正文</strong><span style="display:block;position:absolute;top:100px">被裁切的附文</span></p></div><h1 style="margin:0;font:24px Arial;height:32px"><span style="display:inline-block">能量</span><span style="display:inline-block">守恒</span></h1>' },
    frame: { width: 300, height: 160, transform: [1, 0, 0, 1, 40, 40] } };
  project.instances[locationId].childIds = ['tiny-rich-program'];
  const snapshot = { ...originalPage(22).snapshot, documentId: 'rich-' + randomUUID(), epoch: randomUUID(), revision: 0,
    model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } } };
  const pagePath = componentProjectFiles(project, snapshot.model.resources).find(file => file.kind === 'structure'
    && file.target?.kind === 'container' && file.target.container.kind === 'surface').path;
  const coordinator = new s.ComponentProjectFileCoordinator({ document: async () => snapshot,
    scope: () => ({ kind: 'surfaces', surfaces: [{ surfaceId: locationId }] }),
    apply: async () => { throw new Error('Read-only independent fixture'); }, source: async () => { throw new Error('No live source reads'); } });
  const scopes = await s.api.currentCreationScopes({ project: 'independent-rich', paths: [pagePath] },
    target => coordinator.prepareTaskTargetInputs(s.parentRunId, target));
  const observation = await s.views.observeFrozen({ runId: s.parentRunId, requestId: 'rich-text', snapshot, locationId });
  const assess = text => evaluateNecessaryConditions({ criteria: '只判断指定连续富文本，其他装饰文字不扩大阻断范围。', checks: [],
    conditions: [{ id: 'rich-required', kind: 'visible-text', text, description: '指定正文完整可见' }] }, scopes,
    new Map([[pagePath, snapshot]]), new Map([[pagePath, observation]]));
  const row = { independentFixture: true, originalBytesModified: false, html: project.instances['tiny-rich-program'].data.html,
    observation, visibleRequired: assess('完整正文'), clippedRequired: assess('被裁切的附文'), inlineBlockRequired: assess('能量守恒') };
  const image = await s.views.readResource({ runId: s.parentRunId, resourceId: observation.image.resourceId });
  fs.writeFileSync(path.join(s.directory, 'rich-text.png'), image.bytes);
  s.facts.richText = row;
  write(s.directory, 'rich-text.json', row); write(s.directory, 'evidence.json', s.facts);
  return row;
}

async function interaction() {
  const s = state, review = { criteria: 'P22 原“保存本页填写”动作应真正保存并显示成功状态。', checks: ['interaction'], maxRepairs: 0 };
  const capture = await captured(22, review, review), runtime = capture.candidate.runtimes[0];
  const file = capture.candidate.files.find(value => value.name === runtime.file);
  const sealed = await s.jobs.readArtifact(s.parentRunId, capture.jobId, file.name);
  assert.equal(sha(sealed.bytes), file.digest);
  const frozen = { ...capture.snapshot, model: new s.CourseV10Driver().load(sealed.bytes) };
  const binding = { candidateId: capture.candidate.id, scope: runtime.scope, scopeVersion: runtime.scopeVersion };
  const jobId = 'delegate-local-check-' + randomUUID(), childRunId = 'deterministic-check-' + randomUUID(), receipts = [];
  let observedFailure;
  s.runs.add(childRunId);
  const nativeRunner = { available: () => true, message: async () => {}, run: async (request, options) => {
    await options.onPrepared?.({ runId: childRunId }); await options.onStarted?.();
    const observe = () => s.views.observeFrozen({ runId: childRunId, requestId: 'p22-observe-' + receipts.length,
      snapshot: frozen, locationId: runtime.locationId, frozenCandidate: binding, signal: options.signal });
    let before = await observe();
    receipts.push({ callId: 'p22-observe', tool: 'view.observe', result: { kind: 'read', data: before } });
    write(s.directory, 'p22-action-receipts.json', receipts);
    fs.writeFileSync(path.join(s.directory, 'p22-before-action.png'),
      (await s.views.readResource({ runId: childRunId, resourceId: before.image.resourceId })).bytes);
    const input = before.elements.find(element => element.editable && element.tag === 'input');
    assert(input, 'Original P22 must expose a real editable field');
    const filled = await s.actions.inputPublished(childRunId, { operationId: 'p22-fill', handle: input.handle, value: '零模型原保存动作验证' });
    receipts.push({ callId: 'p22-fill', tool: 'view.input', result: { kind: 'read', data: filled } });
    write(s.directory, 'p22-action-receipts.json', receipts);
    const save = filled.elements.find(element => element.text === '保存本页填写' || element.label === '保存本页填写');
    assert(save, 'Original P22 must expose its author save control');
    const clicked = await s.actions.clickPublished(childRunId, { operationId: 'p22-save-once', handle: save.handle });
    receipts.push({ callId: 'p22-save-once', tool: 'view.click', result: { kind: 'read', data: clicked } });
    write(s.directory, 'p22-action-receipts.json', receipts);
    const after = await observe();
    receipts.push({ callId: 'p22-after', tool: 'view.observe', result: { kind: 'read', data: after } });
    write(s.directory, 'p22-action-receipts.json', receipts);
    fs.writeFileSync(path.join(s.directory, 'p22-after-save.png'),
      (await s.views.readResource({ runId: childRunId, resourceId: after.image.resourceId })).bytes);
    const securityError = [...(clicked.errors || []), ...(after.errors || [])].some(error => /SecurityError|localStorage|access is denied/i.test(error.message));
    const successVisible = [...clicked.structure, ...after.structure].some(text => text.includes('已保存此浏览器中的填写内容'));
    observedFailure = { securityError, successVisible, saveDispatch: clicked.actionReceipt,
      enteredValue: filled.elements.find(element => element.value === '零模型原保存动作验证')?.value ?? null };
    assert.equal(securityError, true, 'Expected the retained original localStorage failure');
    assert.equal(successVisible, false, 'Original failed save cannot claim success');
    const verdict = { candidateId: capture.candidate.id, assessments: [{ check: 'interaction', verdict: 'blocking',
      issues: [{ severity: 'blocking', scope: runtime.scope, description: '实际点击原保存控件后发生 localStorage SecurityError，未出现原成功状态。' }] }] };
    const text = JSON.stringify(verdict);
    return { taskId: request.taskId, childRunId, status: 'verified', candidateComplete: true, artifacts: [],
      summary: text, textDelivery: { text, complete: true }, reason: 'Deterministic judge consumed actual frozen action receipts', externalChangesPossible: false };
  } };
  const checkJobs = new s.DelegationJobService({ directory: path.join(s.directory, 'check-jobs'),
    copyRootBase: path.join(s.directory, 'check-copies'), nativeRunner });
  const wanted = new Set(s.api.creationReviewSources(capture.candidate, review)), sources = [];
  for (const source of capture.candidate.files.filter(file => wanted.has(file.source))) {
    const read = await s.jobs.readArtifact(s.parentRunId, capture.jobId, source.name);
    sources.push({ source: source.source, name: source.name, mimeType: source.mimeType, version: source.digest,
      bytes: read.bytes, modelRole: source.modelRole });
  }
  await checkJobs.startNative({ runId: s.parentRunId, jobId, taskId: jobId, permission: 'read-only',
    intent: { goal: review.criteria, delivery: 'text' }, sources,
    frozenReview: { candidateId: capture.candidate.id, sourceJob: capture.jobId,
      scopes: [{ path: runtime.scope, version: runtime.scopeVersion, snapshot: frozen, locationId: runtime.locationId }] } });
  const job = await waitReady(checkJobs, s.parentRunId, jobId);
  const proof = { candidateId: capture.candidate.id, jobId, childRunId, childStatus: 'completed', receipts };
  const reply = { kind: 'read', data: { job: jobId, snapshot: job } };
  const gate = s.api.evaluateCreationReview({ candidate: capture.candidate, reply, review, attempt: 0 }, proof);
  const missingActions = s.api.evaluateCreationReview({ candidate: capture.candidate, reply, review, attempt: 0 },
    { ...proof, receipts: receipts.filter(receipt => receipt.tool === 'view.observe') });
  const row = { page: 22, candidateId: capture.candidate.id, runtimeDigest: file.digest, runtimeReadFromSealedJob: true,
    judge: 'deterministic substitute', modelRequests: 0, job, proof, observedFailure, gate,
    missingActionsGate: missingActions, delivery: await delivery(capture, gate) };
  s.facts.interaction = row;
  write(s.directory, 'p22-interaction-consumption.json', row); write(s.directory, 'evidence.json', s.facts);
  return row;
}

async function finish() {
  if (!state) return;
  const s = state;
  try {
    for (let index = 0; index < s.originals.length; index++) assert.equal(sha(fs.readFileSync(s.originals[index])), sha(s.originalBytes[index]));
    s.facts.originalInputsUnchanged = true;
    s.facts.forbiddenLiveReads = s.forbiddenLiveReads();
    assert.equal(s.facts.forbiddenLiveReads, 0);
    write(s.directory, 'evidence.json', s.facts);
  } finally {
    for (const runId of s.runs) { s.actions.stopRun(runId); await s.views.stopRun(runId); }
    s.actions.dispose(); s.desktop.dispose();
  }
  return { originalInputsUnchanged: s.facts.originalInputsUnchanged, forbiddenLiveReads: s.facts.forbiddenLiveReads };
}

module.exports = { prepare, necessaryCases, richTextCase, interaction, finish };
