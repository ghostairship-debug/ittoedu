const fs = require('node:fs'), path = require('node:path');
const root = path.resolve('output/local-edit-efficiency-20261108');
const bytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
const sum = values => values.reduce((a, b) => a + b, 0);
const samples = fs.readdirSync(root).flatMap(name => {
  const file = path.join(root, name, 'evidence.json');
  if (!fs.existsSync(file)) return [];
  const e = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!['baseline', 'fixed'].includes(e.label)) return [];
  const tools = e.tools ?? [], requests = e.requests ?? [];
  return [{ label: e.label, directory: path.dirname(file), evidence: file, status: e.status, failure: e.failure ?? null,
    runId: e.runId, build: e.runtime?.buildInfo, fixture: e.fixture, replay: e.fixtureReplay,
    model: e.modelResult, toolInputUtf8Bytes: sum(tools.map(t => bytes(t.call.input))),
    tools: tools.map(t => ({ name: t.call.name, failed: t.result?.kind === 'error', inputUtf8Bytes: bytes(t.call.input),
      fields: Object.keys(t.call.input), intent: t.call.input.intent ?? null,
      edits: t.call.input.edits?.map(edit => ({ oldCharacters: edit.old.length, newCharacters: edit.new.length })),
      fullContentCharacters: t.call.input.content?.length ?? 0 })),
    tokens: { input: sum(requests.map(q => q.usage?.inputTokens ?? q.inputTokens ?? 0)),
      cachedInput: sum(requests.map(q => q.usage?.cachedInputTokens ?? 0)),
      output: sum(requests.map(q => q.usage?.outputTokens ?? q.outputTokens ?? 0)) },
    stageProviderMs: requests.reduce((totals, q) => {
      const p = q.timing?.provider, duration = p?.terminalEventAt && p?.startedAt ? p.terminalEventAt - p.startedAt : 0;
      const calls = tools.filter(t => t.requestId === q.requestId);
      const group = !calls.length ? 'finalReply' : calls.some(t => t.call.name === 'project.apply') ? 'writingRequests' : 'readingRequests';
      totals[group] += duration; return totals;
    }, { readingRequests: 0, writingRequests: 0, finalReply: 0 }),
    authorPreserved: e.onlySuccessChanged === true, humanTitle: e.afterModel?.title, humanFrame: e.afterModel?.frame,
    separateUiSave: e.saveAcceptance?.passed === true, independentCold: e.coldOffline ?? null,
    screenshots: e.screenshots, errors: e.errors, hotInteraction: e.hotInteraction, coldInteraction: e.coldInteraction,
  }];
});
const result = { generatedAt: new Date().toISOString(), script: 'measure-comparison.cjs', samples,
  accounting: 'Every baseline/fixed evidence directory is retained; no passed-only selection. UTF-8 tool inputs include failed attempts. Model time uses createdAt→terminal, not later UI/save/cold checks. Request payload bytes are separate from tool parameter bytes.',
  attribution: 'One same-fixture fresh-conversation run per build; clean retained human snapshot, not repeated live unsaved UI. Baseline may already choose edits correctly. No stable speed conclusion; previous 32.380s run had inherited creation context and is only root-cause evidence, not the matched control.',
  implementation: 'Canonical edits writer/CAS unchanged. Shared schema descriptions expose short edits without intent; invalid intent:edits returns a field-only repair inputChanges, preserving original path/edits.',
};
fs.writeFileSync('output/local-edit-repair-20261108/comparison.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(samples.map(s => ({ label: s.label, status: s.status, wallMs: s.model?.modelWallMs,
  requests: s.model?.requests, tools: s.model?.tools, failedTools: s.model?.failedTools, toolInputUtf8Bytes: s.toolInputUtf8Bytes })), null, 2));
