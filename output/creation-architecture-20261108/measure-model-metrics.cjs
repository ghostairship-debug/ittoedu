/* Read retained evidence only; rerun after additional evidence/final runs appear.
 * node output/creation-architecture-20261108/measure-model-metrics.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = __dirname;
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const relative = file => path.relative(root, file).replaceAll('\\', '/');
const serialized = value => JSON.stringify(value) ?? 'null';
const size = value => { const text = serialized(value); return { utf8Bytes: Buffer.byteLength(text, 'utf8'), utf16CodeUnits: text.length }; };
const total = (values, field) => values.reduce((sum, value) => sum + (Number(value[field]) || 0), 0);
const span = (a, b) => Number.isFinite(a) && Number.isFinite(b) ? b - a : null;
const uniq = values => [...new Set(values)];
const sources = fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()
  && /^(?:ordinary|final)(?:-|$)/.test(entry.name)).flatMap(entry => {
  const file = path.join(root, entry.name, 'evidence.json');
  return fs.existsSync(file) ? [{ file, directory: entry.name, evidence: json(file) }] : [];
}).sort((a, b) => a.evidence.startedAt - b.evidence.startedAt);

// A resume often embeds every prior run. Select its fullest snapshot, never add copies.
const runCopies = new Map();
for (const source of sources) for (const run of source.evidence.runs ?? []) {
  if (!run.runId) continue;
  const copies = runCopies.get(run.runId) ?? [];
  copies.push({ source, run }); runCopies.set(run.runId, copies);
}
const dedupe = (values, key) => [...new Map(values.map((item, index) => [item[key] ?? `unidentified-${index}`, item])).values()];
const directoryNames = new Set(['tools.load', 'course.recipes', 'file.list', 'file.search', 'project.list', 'asset.search', 'skills.list', 'component.search']);
const readNames = new Set(['read', 'inspect', 'project.read', 'file.read', 'skills.read', 'office.inspect', 'material.read', 'component.read']);
const identityKeys = new Set(['id', 'instanceId', 'definitionId', 'surfaceId', 'ownerId', 'assetId', 'rootIds', 'childIds', 'correctOptionIds', 'columnId', 'rowId', 'cellId', 'categoryId', 'seriesId']);
const addressKeys = new Set(['target', 'targets', 'path', 'project', 'from', 'dependsOn']);
const businessKeys = new Set(['text', 'table', 'chart', 'choice', 'reveal', 'sort', 'variable', 'inputs', 'slots', 'content', 'edits']);
function markers(value) {
  const identityFields = [], addressFields = [], businessFields = [], parsedContentFields = [];
  const visit = (item, at, parsed = false) => {
    if (!item || typeof item !== 'object') return;
    for (const [key, child] of Object.entries(item)) {
      const field = [...at, key].join('.');
      if (identityKeys.has(key)) identityFields.push({ field, parsedContent: parsed, ...size(child) });
      if (!parsed && addressKeys.has(key)) addressFields.push({ field, ...size(child) });
      if (!parsed && businessKeys.has(key)) businessFields.push({ field, ...size(child) });
      if (!parsed && key === 'content' && typeof child === 'string' && /^[\s]*[\[{]/.test(child)) {
        try { const parsedValue = JSON.parse(child); parsedContentFields.push(field); visit(parsedValue, [...at, key, '<parsed-json>'], true); } catch { /* authored source is not inferred */ }
      }
      visit(child, [...at, key], parsed);
    }
  };
  visit(value, []); return { identityFields, addressFields, businessFields, parsedContentFields };
}
function succeeded(result) {
  return result?.kind === 'document-operation' ? ['applied', 'unchanged'].includes(result.result?.status)
    : result?.kind === 'read' && ['committed', 'unchanged'].includes(result.data?.commit);
}
function failed(result) {
  return result?.kind === 'error' || result?.kind === 'document-operation' && !['applied', 'unchanged'].includes(result.result?.status)
    || result?.kind === 'read' && ['not_committed', 'unknown'].includes(result.data?.commit);
}
function operations(tool) {
  return tool.call.name === 'batch' && Array.isArray(tool.call.input.operations)
    ? tool.call.input.operations.map((call, index) => ({ call, location: `${tool.callId}.operations[${index}]`, parentResult: tool.result }))
    : [{ call: tool.call, location: tool.callId, parentResult: tool.result }];
}
function plain(value) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  if (Array.isArray(value)) return value.map(plain).join('');
  if (typeof value.text === 'string') return value.text;
  return Object.values(value).filter(item => item && typeof item === 'object').map(plain).join('');
}
const expectedRows = [ ['图书馆', 100, 80, 20, 20], ['食堂', 200, 160, 40, 20], ['教学楼', 300, 270, 30, 10], ['总计', 600, 510, 90, 15] ];
function candidateSemantics(project) {
  const key = instance => { const definition = project.definitions[instance.definitionId]; return definition?.professionalBuiltinKey ?? definition?.implementation?.key; };
  const descendants = id => { const item = project.instances[id]; return item ? [item, ...(item.childIds ?? []).flatMap(descendants)] : []; };
  const pages = (project.rootIds ?? []).map(id => ({ id, nodes: descendants(id), kind: project.instances[id]?.container?.kind }));
  const texts = pages.map(page => page.nodes.filter(node => key(node) === 'guoling.text').map(node => plain(node.data.content)).join('\n'));
  const table = pages[0]?.nodes.find(node => key(node) === 'guoling.table')?.data;
  const tableRows = table?.rows?.map(row => table.columns.map(column => { const cell = row.cells.find(cell => cell.columnId === column.id); return cell?.text ?? plain(cell?.content); })) ?? [];
  if (table?.headerEnabled !== false && table?.columns.some(column => column.header)) tableRows.unshift(table.columns.map(column => plain(column.header)));
  const header = tableRows.find(row => row.some(value => /行动前|改造前|节电前/.test(value)) && row.some(value => /行动后|改造后|节电后/.test(value)));
  const indexes = header && [/行动前|改造前|节电前/, /行动后|改造后|节电后/, /节省|节电量/, /率|比例/].map(pattern => header.findIndex(value => pattern.test(value)));
  const tableCorrect = !!indexes && indexes.every(index => index >= 0) && expectedRows.every(expected => {
    const row = tableRows.find(row => row.some(value => expected[0] === '总计' ? /^(总计|合计|总体|整体)$/.test(value) : value === expected[0]));
    return row && indexes.every((column, index) => Number(row[column].replace(/[,，\s%％]|千瓦时|kWh/gi, '')) === expected[index + 1]);
  });
  const chart = pages[0]?.nodes.find(node => key(node) === 'guoling.chart')?.data;
  const chartCorrect = chart?.chartType === 'bar' && ['前', '后'].every((phase, phaseIndex) => {
    const series = chart.series.filter(series => series.name.includes(phase) && !series.name.includes(phase === '前' ? '后' : '前'));
    return series.length === 1 && expectedRows.slice(0, 3).every(expected => {
      const category = chart.categories.find(category => category.label.trim() === expected[0]);
      return category && series[0].points.find(point => point.categoryId === category.id)?.value === expected[phaseIndex + 1];
    });
  });
  const choice = pages[1]?.nodes.find(node => node.data?.mode === 'choice');
  const labels = choice?.data?.options?.map(option => typeof option === 'string' ? option : option.text) ?? [];
  const choiceCorrect = !!choice && ['15%', '20%', '10%', '25%'].every(label => labels.includes(label))
    && (choice.data.contractVersion === 3 ? choice.data.correctOptionIds?.length === 1
      && choice.data.options.find(option => option.id === choice.data.correctOptionIds[0])?.text === '15%'
      : labels[choice.data.correct] === '15%');
  const feedback = choice?.data?.success ?? '';
  const checks = {
    twoSlidePages: pages.length === 2 && pages.every(page => page.kind === 'slide'),
    nativeTextOnBothPages: pages.length === 2 && texts.every(text => text.length > 0),
    totalsInPageOne: ['600', '510', '90', '15%'].every(value => (texts[0] ?? '').replace(/[,，\s]/g, '').includes(value)),
    fictionalLabel: /虚构.*样例|样例.*虚构/.test(texts.join('\n')),
    nativeTableValues: !!tableCorrect, nativeChartValues: !!chartCorrect,
    actionableAdvicePresent: /关灯|关闭|空调|查漏|巡查/.test(texts[1] ?? ''),
    choiceOptionsAndCorrectAnswer: choiceCorrect,
    feedbackBusinessFactsPresent: ['600', '510', '90', '15%'].every(value => feedback.replace(/[,，\s]/g, '').includes(value))
      && /不能.*平均/.test(feedback) && !!choice?.data?.failure,
  };
  return { completeSemantics: Object.values(checks).every(Boolean), checks,
    choice: choice ? { instanceId: choice.id, definitionId: choice.definitionId, contractVersion: choice.data.contractVersion ?? 'legacy-index',
      stableOptionIds: choice.data.options.every(option => option && typeof option === 'object' && typeof option.id === 'string') } : null,
    localAppendPresent: /先查漏，再节电。/.test(feedback) };
}
const candidateCopies = new Map();
for (const source of sources) {
  const directory = path.join(root, source.directory, 'candidates');
  if (!fs.existsSync(directory)) continue;
  for (const filename of fs.readdirSync(directory).filter(name => name.endsWith('.json'))) {
    const file = path.join(directory, filename), captured = json(file), snapshot = captured.snapshot;
    if (snapshot?.model?.kind !== 'course-v10') continue;
    const key = `${snapshot.documentId}:${snapshot.epoch}:${snapshot.revision}:${snapshot.sequence}`;
    candidateCopies.set(key, { file: relative(file), observedAt: captured.observedAt, operationId: captured.operationId,
      documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, sequence: snapshot.sequence,
      ...candidateSemantics(snapshot.model.project) });
  }
}
const candidates = [...candidateCopies.values()].sort((a, b) => a.observedAt - b.observedAt);
const runs = [...runCopies].map(([runId, copies]) => {
  copies.sort((a, b) => (b.run.requests?.length ?? 0) - (a.run.requests?.length ?? 0)
    || (b.run.tools?.length ?? 0) - (a.run.tools?.length ?? 0) || b.run.updatedAt - a.run.updatedAt);
  const { run, source } = copies[0], requests = dedupe(run.requests ?? [], 'requestId'), tools = dedupe(run.tools ?? [], 'callId');
  const appearances = sources.flatMap(source => Object.entries(source.evidence.phases ?? {}).filter(([, phase]) => phase.runId === runId)
    .map(([phaseName, phase]) => ({ phaseName, phase, source })));
  const firstAppearance = [...appearances].sort((a, b) => a.source.evidence.startedAt - b.source.evidence.startedAt)[0];
  const phase = firstAppearance?.phase ?? {}, phaseName = firstAppearance?.phaseName ?? 'unknown';
  const toolAttempts = tools.map(tool => ({ callId: tool.callId, requestId: tool.requestId, name: tool.call.name,
    state: tool.state, receiptTime: tool.receiptTime ?? null, input: size(tool.call.input),
    resultSerialized: size(tool.result), failed: !!failed(tool.result),
    errorCode: tool.result?.kind === 'error' ? tool.result.code : null,
    category: directoryNames.has(tool.call.name) ? 'directoryDiscovery' : readNames.has(tool.call.name) ? 'read' : 'other',
    ...markers(tool.call.input) }));
  const grouped = new Map();
  for (const item of toolAttempts) { const list = grouped.get(item.name) ?? []; list.push(item); grouped.set(item.name, list); }
  const summarize = list => ({ calls: list.length, failedCalls: list.filter(item => item.failed).length,
    inputUtf8Bytes: total(list.map(item => item.input), 'utf8Bytes'), inputUtf16CodeUnits: total(list.map(item => item.input), 'utf16CodeUnits'),
    rawResultJsonUtf8Bytes: total(list.map(item => item.resultSerialized), 'utf8Bytes') });
  const nested = tools.flatMap(operations);
  const inserts = nested.filter(item => item.call.name === 'object.insert').map(item => ({ location: item.location, kind: item.call.input.kind,
    committedParent: succeeded(item.parentResult), geometryFields: ['x', 'y', 'width', 'height'].filter(key => Object.hasOwn(item.call.input, key)),
    businessFields: ['text', 'table', 'chart', 'choice', 'reveal', 'sort', 'variable'].filter(key => Object.hasOwn(item.call.input, key)) }));
  const batchCalls = tools.filter(tool => tool.call.name === 'batch').map(tool => ({ callId: tool.callId,
    operationCount: tool.call.input.operations.length, commonTargetSupplied: Object.hasOwn(tool.call.input, 'target'),
    commonDependsOnSupplied: Object.hasOwn(tool.call.input, 'dependsOn') }));
  const phaseCandidates = candidates.filter(candidate => candidate.observedAt >= phase.startedAt && candidate.observedAt <= (phase.terminalAt ?? run.updatedAt));
  const firstSemantic = phaseCandidates.find(candidate => candidate.completeSemantics && (phaseName !== 'local' || candidate.localAppendPresent));
  const lastWriteReceiptAt = phase.lastWriteReceiptAt ?? null;
  const eventEnd = sources.flatMap(item => item.evidence.events ?? []).find(event => event.runId === runId && event.type === 'run.end');
  const saveCalls = tools.filter(tool => ['file.save', 'project.save', 'task.delivery'].includes(tool.call.name)).map(tool => ({ callId: tool.callId, receiptTime: tool.receiptTime,
    status: tool.result?.data?.status ?? null, savedRevision: tool.result?.data?.savedRevision ?? null }));
  return { runId, role: phaseName, cohort: run.input?.workspaceRoot?.includes('ordinary-neJnr5') ? 'baseline' : run.input?.workspaceRoot?.includes('ordinary-E7VJa2') ? 'new' : source.evidence.scenario,
    selectedRunSource: `${relative(source.file)}#/runs/${source.evidence.runs.findIndex(item => item.runId === runId)}`,
    duplicateEvidenceCopies: copies.length, evidenceSources: uniq(copies.map(copy => relative(copy.source.file))), status: run.status,
    actualModels: uniq(requests.map(request => request.actualModel).filter(Boolean)), provider: run.input.selection?.connection?.provider,
    effort: run.input.selection?.parameters?.reasoning?.effort ?? null,
    requests: requests.length, requestFailures: requests.filter(request => request.state === 'failed').length,
    tools: summarize(toolAttempts), errors: toolAttempts.filter(item => item.failed).map(({ callId, name, errorCode, input }) => ({ callId, name, errorCode, input })),
    requestsPayloadUtf8Bytes: total(requests.map(request => request.payload ?? {}), 'serializedBytes'),
    tokens: { input: total(requests.map(request => request.usage ?? request), 'inputTokens'),
      cachedInput: total(requests.map(request => request.usage ?? {}), 'cachedInputTokens'),
      cacheWriteInput: total(requests.map(request => request.usage ?? {}), 'cacheWriteInputTokens'),
      output: total(requests.map(request => request.usage ?? request), 'outputTokens'),
      reasoning: total(requests.map(request => request.usage ?? {}), 'reasoningTokens') },
    costs: { directoryDiscovery: summarize(toolAttempts.filter(item => item.category === 'directoryDiscovery')),
      reads: summarize(toolAttempts.filter(item => item.category === 'read')), byTool: Object.fromEntries([...grouped].map(([name, list]) => [name, summarize(list)])) },
    mechanicalInputMarkers: { objectInsertCalls: inserts.length, objectInsertGeometryFields: inserts.reduce((sum, item) => sum + item.geometryFields.length, 0), inserts,
      internalIdentityFieldOccurrences: toolAttempts.reduce((sum, item) => sum + item.identityFields.length, 0),
      addressFieldOccurrences: toolAttempts.reduce((sum, item) => sum + item.addressFields.length, 0),
      businessFieldOccurrences: toolAttempts.reduce((sum, item) => sum + item.businessFields.length, 0),
      batchCalls, commonBatchFieldsActuallyUsed: batchCalls.some(item => item.commonTargetSupplied || item.commonDependsOnSupplied) },
    choiceAdoption: { standaloneChoiceCalls: inserts.filter(item => item.kind === 'choice'),
      choiceRecipeCalls: nested.filter(item => item.call.name === 'surface.recipe' && item.call.input.recipeId === 'choice-feedback-v1').map(item => ({ location: item.location, committedParent: succeeded(item.parentResult) })),
      semanticCandidateChoice: firstSemantic?.choice ?? null },
    timing: { phaseSource: firstAppearance ? `${relative(firstAppearance.source.file)}#/phases/${phaseName}` : null,
      startedAt: phase.startedAt ?? null, submittedAt: phase.submissionAttemptedAt ?? null,
      modelStageWallMs: phase.modelWallMs ?? null, modelStageWallDefinition: 'Retained evidence phases.modelWallMs; not summed request durations or harness duration.',
      terminalAt: phase.terminalAt ?? null, terminalObservedAt: phase.terminalObservedAt ?? null,
      naturalRunEndAt: eventEnd?.time ?? null, lastRequestFinishReason: requests.at(-1)?.finishReason ?? null,
      firstCompleteSemanticCandidate: firstSemantic ? { file: firstSemantic.file, documentId: firstSemantic.documentId, revision: firstSemantic.revision,
        observedAt: firstSemantic.observedAt, millisecondsFromPhaseStart: span(phase.startedAt, firstSemantic.observedAt), checks: firstSemantic.checks } : null,
      independentVisualT1: null, independentVisualT1Status: 'Automated metrics do not perform visual acceptance; see independent-acceptance.json for qualified versions, bounded T1 observations and limits.',
      firstSemanticCandidateToLastWriteReceiptMs: firstSemantic ? span(firstSemantic.observedAt, lastWriteReceiptAt) : null,
      firstSemanticCandidateToNaturalEndMs: firstSemantic ? span(firstSemantic.observedAt, phase.terminalAt) : null,
      firstSemanticCandidateToWritingSettledObservedMs: firstSemantic ? span(firstSemantic.observedAt, phase.activeWritingSettledObservedAt) : null,
      lastWriteReceiptAt, writingSettledObservedAt: phase.activeWritingSettledObservedAt ?? null,
      saveCalls, saveTailIsRequiredInitialSave: phaseName === 'creation' && saveCalls.length > 0,
      handoffReadyObservations: appearances.filter(item => item.phase.handoffReadyObservedAt).map(item => ({ evidence: relative(item.source.file), at: item.phase.handoffReadyObservedAt })) },
    toolAttempts,
  };
}).sort((a, b) => a.timing.startedAt - b.timing.startedAt);

const cohorts = ['baseline', 'new'].map(cohort => {
  const cohortRuns = runs.filter(run => run.cohort === cohort);
  const associated = sources.filter(source => (source.evidence.runs ?? []).some(run => cohortRuns.some(item => item.runId === run.runId)));
  const first = associated[0], latest = associated.at(-1), human = [...associated].reverse().find(source => source.evidence.human)?.evidence.human;
  const creation = cohortRuns.find(run => run.role === 'creation'), local = cohortRuns.find(run => run.role === 'local');
  const verification = associated.flatMap(source => ['creation', 'local'].flatMap(role => {
    const phase = source.evidence.phases?.[role], prefix = role === 'creation' ? 'hot-' : 'local-';
    const shots = (source.evidence.screenshots ?? []).filter(shot => shot.name.startsWith(prefix));
    const terminal = role === 'creation' ? source.evidence.creationMechanicalPassedAt : source.evidence.localInteraction?.observedAt;
    return shots.length && Number.isFinite(terminal) ? [{ evidence: relative(source.file), role, startedAt: Math.min(...shots.map(shot => shot.at)),
      completedAt: terminal, elapsedMs: terminal - Math.min(...shots.map(shot => shot.at)), phaseRunId: phase?.runId ?? null,
      scope: 'Recorded screenshot/action acceptance window; not all acceptance/setup/retry time.' }] : [];
  }));
  return { cohort, uniqueRunIds: cohortRuns.map(run => run.runId), modelStageWallMs: total(cohortRuns.map(run => run.timing), 'modelStageWallMs'),
    firstHarnessStartedAt: first?.evidence.startedAt ?? null, latestHarnessFinishedAt: latest?.evidence.finishedAt ?? null,
    elapsedAcrossHarnessAndResumesMs: span(first?.evidence.startedAt, latest?.evidence.finishedAt),
    elapsedMeaning: 'Includes setup, verification, failed assertions, relaunches, and time between attempts; not model speed.',
    explicitHumanWaitMs: null, explicitHumanWaitStatus: 'No dedicated human idle/wait interval recorded; do not infer from the gap.',
    humanEditing: human ? { startedAt: human.startedAt, completedAt: human.completedAt, elapsedMs: span(human.startedAt, human.completedAt),
      noSaveBeforeAi: human.noSaveBeforeAi, preservedAfterAi: human.preservedAfterAi } : null,
    gapCreationTerminalToHumanStartMs: span(creation?.timing.terminalAt, human?.startedAt),
    gapMeaning: 'Contains acceptance/relaunch/idle time; not assigned wholly to human wait or product latency.',
    humanCompleteToLocalSubmissionMs: span(human?.completedAt, local?.timing.submittedAt), verification,
    latestEvidence: latest ? relative(latest.file) : null, latestEvidenceStatus: latest?.evidence.status ?? 'pending' };
});
const finals = runs.filter(run => run.cohort === 'final');
const report = {
  generatedAt: new Date().toISOString(), script: 'measure-model-metrics.cjs',
  scope: 'Current ordinary baseline/old handoff/new ordinary and every available ordinary resume; final evidence auto-included when present.',
  accounting: { runDeduplication: 'One runId once; select fullest retained run snapshot. Requests keyed by requestId and tool attempts by callId within that run. Identical payload retries with different IDs still count.',
    inputCost: 'Sum JSON.stringify(tool.call.input), including every failed attempt. UTF-8 bytes and JavaScript UTF-16 code units reported separately. Batch children are included once inside the parent input, not added again.',
    payloadCost: 'Request payload.serializedBytes is separate from tool-input bytes; tokens/cache come from each unique request usage.',
    readCost: 'Directory/discovery and reads are named sets; raw result JSON bytes measure retained journal output, not exact provider-delivered text or tokens.',
    markers: 'Structural identity/address/business fields are occurrence markers, not an additive cost partition. Only JSON-valued content strings are parsed; arbitrary Source text is not guessed.',
    geometry: 'Count supplied x/y/width/height on every object.insert attempt, including nested canonical batch children. Other coordinates and recipe frames are not conflated.',
    semantics: 'Read exact retained candidate author data: two slides, native text/table/chart values, advice, option/answer and feedback facts. Does not prove visible fit, click behavior, hidden initial feedback or visual quality.',
    attribution: 'One ordinary task per build; no stable speed claim. New sample still supplies 44 object.insert geometry fields. Choice adoption and fewer lookups do not prove automatic geometry caused speed changes.',
    T1: 'No visual acceptance is performed by this script. See independent-acceptance.json; do not equate candidate time, run.end or mechanical completion with T1.' },
  evidence: sources.map(source => ({ path: relative(source.file), scenario: source.evidence.scenario, status: source.evidence.status, phase: source.evidence.phase,
    startedAt: source.evidence.startedAt, finishedAt: source.evidence.finishedAt ?? null, resumedFrom: source.evidence.resumedFrom?.path ? relative(source.evidence.resumedFrom.path) : null,
    failurePreserved: !!source.evidence.failure || !!source.evidence.resumedFrom?.failure,
    build: source.evidence.runtime?.buildInfo ?? null, uniqueRunIdsReferenced: uniq((source.evidence.runs ?? []).map(run => run.runId)) })),
  uniqueRunCount: runs.length, cohorts, runs, candidates,
  final: { status: finals.length ? 'available-see-runs-and-evidence' : 'pending', uniqueRunIds: finals.map(run => run.runId),
    note: 'No final result is invented before its evidence appears. Rerun this script to update.' },
};
fs.writeFileSync(path.join(root, 'model-metrics.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ output: 'output/creation-architecture-20261108/model-metrics.json', uniqueRunCount: runs.length,
  runs: runs.map(run => ({ runId: run.runId, cohort: run.cohort, role: run.role, requests: run.requests, tools: run.tools.calls,
    errors: run.tools.failedCalls, inputBytes: run.tools.inputUtf8Bytes, chars: run.tools.inputUtf16CodeUnits,
    modelWallMs: run.timing.modelStageWallMs, semanticRevision: run.timing.firstCompleteSemanticCandidate?.revision,
    geometryFields: run.mechanicalInputMarkers.objectInsertGeometryFields })), final: report.final.status }, null, 2));
