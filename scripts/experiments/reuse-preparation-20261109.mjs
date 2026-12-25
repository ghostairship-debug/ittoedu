/** Narrow P0 acceptance. Default modes make no model calls; model is explicit opt-in.
 * Reuses the production MCP, OAuth bootstrap and execution trace. No alternate writer/provider.
 * node --import tsx scripts/experiments/reuse-preparation-20261109.mjs --mode freeze --label baseline
 * node --import tsx scripts/experiments/reuse-preparation-20261109.mjs --mode gateway --label baseline --carrier <frozen carrier>
 * Real model: --mode model --label baseline --carrier <carrier> --case reuse --effort low --allow-model
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const root = process.cwd(), base = path.resolve('output/reuse-preparation-20261109');
const args = process.argv.slice(2), option = (key, fallback) => { const i = args.indexOf('--' + key); return i < 0 ? fallback : args[i + 1]; };
const mode = option('mode', 'gateway'), label = option('label', 'candidate');
assert(/^[a-z0-9-]+$/.test(label), 'Use a short label');
const carrier = path.resolve(option('carrier', root));
const gatewayPort = Number(option('port', label === 'baseline' ? '45359' : '45360'));
assert(Number.isInteger(gatewayPort) && gatewayPort >= 1024 && gatewayPort <= 65535);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async (file, value) => fs.writeFile(file, JSON.stringify(value, null, 2) + '\n');
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
async function screenshot(page, filename) {
  const session = await page.context().newCDPSession(page); let timer;
  try {
    const shot = await Promise.race([session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }), new Promise((_resolve, reject) => { timer = setTimeout(() => reject(Error('Screenshot observation exceeded 8 seconds')), 8000); })]);
    await fs.writeFile(filename, Buffer.from(shot.data, 'base64'));
  } finally { clearTimeout(timer); await session.detach().catch(() => {}); }
}
const packageId = 'library_38d6d6ee-f23b-43ed-874d-d2e76eb385c4';
const archive = path.resolve('docs/creative-production/works/sound-shapes/assets/paired-trace/' + packageId + '@1.0.0.h5component');
const queries = [
  { id: 'native-general-layout', query: '把图片放在左侧，说明文字放在右侧，两部分保持在同一行并能分别修改。', expects: 'the ordinary native layout mechanism, without requiring an entire template' },
  { id: 'natural-mechanism', query: '拖动一个位置，同时查看两组数据在同一时刻的数值和差值', expects: 'the useful comparison mechanism, without leaking its package name' },
  { id: 'explicit-layout', query: '制作黑底金色的不规则放射状城市海报，只需独立文字和形状，不要整页模板或互动', expects: 'no unrelated whole-page template' },
  { id: 'no-match', query: '用摄像头手势操纵实时三维流体雕塑', expects: 'no suitable asset; empty is valid' },
  { id: 'high-value', query: '两组温度随时间变化，可拖动查看当前读数和差值，并能修改数据、单位与配色', expects: 'the applicable editable comparison mechanism' },
  { id: 'benchmark', query: '旧站的一天 雨后周末市集', expects: 'benchmark/editorial provenance, never assumed premium quality' },
  { id: 'generic-label-only', query: '通用', expects: 'a general subject label alone must not promote a specific comparison asset' },
];
const prompts = {
  reuse: '请在当前空工作空间制作一页可编辑的中文GLX《午后室内外温度》。在同一横轴比较室内和室外温度，拖动时间位置时同时显示两组当前读数与差值。时间为12、13、14、15、16、17时；室内依次为27、28、29、29、28、27摄氏度；室外依次为30、33、35、34、32、30摄氏度。采用暖白背景、蓝色室内线和橙色室外线，标题、图例、单位清楚可读。只需这一页和这一项交互，数据与程序应可继续修改。若已有适合机制可以直接复用，无适合机制就直接原创。保存为“午后室内外温度.glx”，完成首个完整可用版本后结束。',
  original: '请在当前空工作空间制作一页可编辑的中文GLX《夜间步行观察》，1280×720。黑底、金色字，标题置于左上；两段正文分别为“从街灯照亮的边缘辨认路径。”和“停下来，记录声音、方向与距离。”，四个不同大小的金色圆点沿右侧斜向排列。只需要独立可编辑的文字和图形，不要互动、卡片网格、整页模板或旧站与市集的场景。保存为“夜间步行观察.glx”，完成首个完整可用版本后结束。',
};

async function freeze() {
  const directory = path.join(base, label, 'carrier');
  assert(!existsSync(directory), 'Never overwrite a frozen carrier');
  await fs.mkdir(directory, { recursive: true });
  const entries = ['package.json', 'dist-electron', 'dist-renderer', 'dist-player', 'resources', 'artifacts/ai-capabilities', '.agents/skills', 'creative-reference', 'tests/e2e/helpers/oauthLunaMain.cjs'];
  const files = [];
  const record = async relative => {
    const stat = await fs.stat(path.join(directory, relative));
    if (stat.isDirectory()) for (const name of (await fs.readdir(path.join(directory, relative))).sort()) await record(path.join(relative, name));
    else { const bytes = await fs.readFile(path.join(directory, relative)); files.push({ path: relative.replaceAll('\\', '/'), bytes: bytes.length, sha256: sha(bytes) }); }
  };
  for (const entry of entries) if (existsSync(path.join(root, entry))) {
    await fs.mkdir(path.dirname(path.join(directory, entry)), { recursive: true });
    await fs.cp(path.join(root, entry), path.join(directory, entry), { recursive: true, errorOnExist: true, force: false });
    await record(entry);
  }
  await fs.symlink(path.join(root, 'node_modules'), path.join(directory, 'node_modules'), 'junction');
  const build = JSON.parse(await fs.readFile(path.join(directory, 'dist-electron/main/build-info.json'), 'utf8'));
  await json(path.join(base, label, 'carrier-manifest.json'), { label, capturedAt: new Date().toISOString(), carrier: directory, build, files, contentDigest: sha(JSON.stringify(files)), dependencies: 'existing repository node_modules junction; no install' });
  console.log(JSON.stringify({ mode, carrier: directory, build, files: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0) }));
}

async function launchGateway(directory, workspace, profile, suffix = '') {
  await fs.mkdir(profile, { recursive: true });
  // Match the production launcher's protected one-use handoff; never persist its token.
  const handoff = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-mcp-connect-'));
  const readyFile = path.join(handoff, 'ready.json'), logFile = path.join(directory, 'gateway' + suffix + '.log');
  const env = { ...process.env, VITE_DEV_SERVER_URL: '', COURSEWARE_E2E_BACKGROUND: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(path.join(root, 'node_modules/electron/dist/electron.exe'), [carrier, '--headless-mcp', '--workspace=' + workspace, '--permission=workspace', '--port=' + gatewayPort, '--user-data-dir=' + profile, '--mcp-ready-file=' + readyFile, '--ready-json'], { cwd: carrier, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  child.stdout.on('data', value => fs.appendFile(logFile, value)); child.stderr.on('data', value => fs.appendFile(logFile, value));
  const exit = new Promise(resolve => child.once('exit', code => resolve(code)));
  let ready;
  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null) throw Error('Gateway exited before ready: ' + child.exitCode);
    try { ready = JSON.parse(await fs.readFile(readyFile, 'utf8')); break; } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  await fs.rm(handoff, { recursive: true, force: true });
  if (!ready?.endpoint || ready.ownership !== 'owned' || ready.workspaceMismatch) {
    if (child.connected) child.send({ type: 'mcp-stop' });
    await Promise.race([exit, new Promise(resolve => setTimeout(resolve, 5000).unref())]);
    if (child.exitCode === null) child.kill();
    throw Error('Requires this isolated owned Gateway: ' + (ready?.message ?? 'no protected ready handoff'));
  }
  const client = new Client({ name: 'reuse-preparation-20261109', version: '1' }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL(ready.endpoint)); await client.connect(transport);
  let seq = 0; const calls = [];
  const call = async (name, input) => {
    const startedAt = Date.now(), response = await client.callTool({ name, arguments: input }, undefined, { timeout: 120000 });
    const result = response.structuredContent?.result ?? response.structuredContent ?? response.content;
    const fact = { call: { name, input }, startedAt, endedAt: Date.now(), elapsedMs: Date.now() - startedAt, result, isError: !!response.isError };
    calls.push(fact); await json(path.join(directory, suffix.replace(/^-/, '') + String(++seq).padStart(3, '0') + '-' + name + '.json'), fact);
    if (response.isError || result?.kind === 'error') throw Error(name + ': ' + JSON.stringify(result));
    return result;
  };
  const stop = async () => { await transport.terminateSession().catch(() => {}); await client.close().catch(() => {}); if (child.connected) child.send({ type: 'mcp-stop' }); const code = await Promise.race([exit, new Promise(resolve => setTimeout(() => resolve('timeout'), 15000).unref())]); assert.equal(code, 0, 'Owned Gateway must stop normally'); };
  return { call, calls, stop, ready, child };
}

async function seed(host, workspace) {
  const target = path.join(workspace, path.basename(archive)); await fs.copyFile(archive, target);
  await host.call('tools.load', { names: ['asset.import', 'asset.use', 'project.list', 'project.read', 'project.apply', 'file.save', 'file.create'] });
  const imported = await host.call('asset.import', { file: target }); assert.equal(imported.data?.status, 'imported');
  return { path: target, sha256: sha(await fs.readFile(target)), packageId, version: '1.0.0' };
}

async function gateway() {
  const directory = path.join(base, label, 'gateway-' + stamp()), workspace = path.join(directory, 'workspace'), profile = path.join(directory, 'profile');
  await fs.mkdir(workspace, { recursive: true });
  const facts = { mode, label, directory, carrier, modelCalls: 0, startedAt: Date.now(), queries: [], status: 'running' };
  const persist = () => json(path.join(directory, 'evidence.json'), facts);
  let host;
  try {
    facts.build = JSON.parse(await fs.readFile(path.join(carrier, 'dist-electron/main/build-info.json'), 'utf8'));
    host = await launchGateway(directory, workspace, profile); facts.pid = host.ready.pid;
    facts.asset = await seed(host, workspace);
    for (const item of queries) {
      const result = await host.call('asset.search', { query: item.query, limit: 5 });
      facts.queries.push({ ...item, result: result.data, elapsedMs: host.calls.at(-1).elapsedMs }); await persist();
    }
    // Benchmark works are reference documents, not installed h5component assets.
    // Check the real thin entry and its current authorized consumer separately.
    facts.referenceEntry = {};
    try {
      facts.referenceEntry.skill = (await host.call('file.read', { source: 'skill', sourceId: 'orchestrate-workflow', path: 'references/creative-reference.md' })).data;
      facts.referenceEntry.index = (await host.call('file.read', { path: path.join(carrier, 'creative-reference/README.md') })).data;
      facts.referenceEntry.productionIndex = (await host.call('file.read', { path: path.join(carrier, 'docs/creative-production/README.md') })).data;
    } catch (error) { facts.referenceEntry.failure = String(error); }
    await persist();
    facts.exact = (await host.call('asset.search', { query: '同轴双曲线读数器', limit: 5 })).data;
    const candidate = facts.exact.candidates.find(value => value.packageId === packageId); assert(candidate, 'Exact asset control must be discoverable');
    facts.detail = (await host.call('asset.search', { packageId, version: '1.0.0', sourceId: candidate.sourceId })).data;
    const filename = path.join(workspace, '采用修改验证.glx');
    facts.created = await host.call('file.create', { path: workspace, name: path.basename(filename) });
    const listed = await host.call('project.list', { project: filename });
    facts.initialList = listed.data;
    const files = listed.data?.files ?? listed.data?.entries ?? [];
    const page = files.find(value => /^pages[\\/].*\.json$/.test(value.path) && value.type !== 'directory');
    assert(page?.path, 'Use the page path returned by project.list');
    facts.adopted = await host.call('asset.use', { project: filename, path: page.path, packageId, version: '1.0.0', sourceId: candidate.sourceId });
    const after = await host.call('project.list', { project: filename }); facts.adoptedList = after.data;
    const source = (after.data?.files ?? after.data?.entries ?? []).find(value => /[\\/]scenario\.js$/.test(value.path));
    assert(source?.path, 'Adopted asset must retain editable scenario Source');
    const before = (await host.call('project.read', { project: filename, path: source.path, full: true })).data;
    assert.equal(before.complete, true); assert.equal(typeof before.content, 'string');
    assert.equal(before.content.split("label:'曲线 A'").length, 2, 'Known one business label in the fixed asset');
    const changedSource = before.content.replace("label:'曲线 A'", "label:'室内温度'").replace('values:[1,3,2,4,3]', 'values:[2,4,3,5,4]');
    assert.notEqual(changedSource, before.content);
    facts.sourceEdit = await host.call('project.apply', { project: filename, path: source.path, content: changedSource });
    assert.equal(facts.sourceEdit.data?.commit, 'committed');
    if (args.includes('--official-control')) {
      const search = (await host.call('asset.search', { query: '图片装饰容器', limit: 5 })).data;
      const official = search.candidates.find(value => value.packageId === 'com.ittoedu.visual.image-frame');
      assert(official, 'The observed official image container is discoverable after the catalog pin repair');
      facts.officialControl = { search, detail: (await host.call('asset.search', { packageId: official.packageId, version: official.version, sourceId: official.sourceId })).data,
        adopted: await host.call('asset.use', { project: filename, path: page.path, packageId: official.packageId, version: official.version, sourceId: official.sourceId }) };
    }
    facts.saved = await host.call('file.save', { target: facts.created.data.target });
    facts.savedSha256 = sha(await fs.readFile(filename)); facts.hotCalls = host.calls;
    await host.stop(); host = undefined;
    host = await launchGateway(directory, workspace, profile, '-cold'); facts.coldPid = host.ready.pid; assert.notEqual(facts.coldPid, facts.pid);
    await host.call('tools.load', { names: ['project.read', 'project.list'] });
    const cold = (await host.call('project.read', { project: filename, path: source.path, full: true })).data;
    assert.equal(cold.content, changedSource); assert.equal(sha(await fs.readFile(filename)), facts.savedSha256);
    if (facts.officialControl) facts.officialControl.coldList = (await host.call('project.list', { project: filename })).data;
    facts.coldSource = { path: source.path, bytes: Buffer.byteLength(cold.content), sha256: sha(cold.content), complete: cold.complete };
    facts.coldCalls = host.calls; facts.status = 'gateway-adopt-source-save-cold-passed';
    facts.boundary = 'Fixed queries and designated exact adoption prove software behavior; natural model selection, visual quality and net benefit require their separate observations. The fixed business label/data Source edit is verified hot and cold.';
  } catch (error) { facts.status = 'failed'; facts.failure = String(error); process.exitCode = 1; }
  finally { if (host) await host.stop().catch(error => { facts.stopFailure = String(error); process.exitCode = 1; }); facts.finishedAt = Date.now(); await persist(); console.log(JSON.stringify({ evidence: path.join(directory, 'evidence.json'), status: facts.status, failure: facts.failure })); }
}

async function model() {
  assert(args.includes('--allow-model'), 'Real model requires explicit --allow-model after baseline/entry review');
  const task = option('case', 'reuse'), effort = option('effort', 'low'); assert(prompts[task]); assert(['low', 'high'].includes(effort));
  assert(process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE, 'Use the existing authorized OAuth owner; never substitute another provider');
  const directory = path.join(base, label, 'model-' + task + '-' + stamp()), workspace = path.join(directory, 'workspace'), profile = path.join(directory, 'profile');
  await fs.mkdir(workspace, { recursive: true });
  const facts = { mode, label, task, effort, directory, carrier, prompt: prompts[task], promptSha256: sha(prompts[task]), startedAt: Date.now(), status: 'preparing', runs: [] };
  const persist = () => json(path.join(directory, 'evidence.json'), facts);
  let app, page, gatewayHost;
  try {
    gatewayHost = await launchGateway(directory, workspace, profile); facts.asset = await seed(gatewayHost, workspace); await gatewayHost.stop(); gatewayHost = undefined;
    await fs.unlink(facts.asset.path); // The model sees the same library, not an answer-bearing package filename.
    const { oauthLunaLaunch } = await import(pathToFileURL(path.join(root, 'tests/e2e/helpers/oauthLunaLaunch.ts')).href);
    const { _electron } = await import('@playwright/test');
    const { chooseM20Workspace, closeM20, m20Row } = await import(pathToFileURL(path.join(root, 'tests/e2e/helpers/g20M20Harness.ts')).href);
    const launch = oauthLunaLaunch(carrier, directory, profile, effort, 1), env = { ...process.env, VITE_DEV_SERVER_URL: '', COURSEWARE_E2E_BACKGROUND: '0' };
    for (const key of ['ELECTRON_RUN_AS_NODE', 'TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY']) delete env[key];
    app = await _electron.launch({ cwd: carrier, executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: launch.args, env });
    page = await app.firstWindow(); page.setDefaultTimeout(15000); await chooseM20Workspace(app, page, workspace);
    facts.runtime = await app.evaluate(({ app }) => { const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json'); return { pid: process.pid, userData: app.getPath('userData'), appPath: app.getAppPath(), build: load('./dist-electron/main/build-info.json') }; });
    await fs.mkdir(path.join(directory, 'candidates'));
    await app.evaluate(({ app }, directory) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json'), fs = load('node:fs'), path = load('node:path');
      const host = load('./dist-electron/main/workbench/documentHost.js').documentHost();
      globalThis.__reuseCandidates = []; globalThis.__reuseSaves = [];
      host.subscribeEvents(event => {
        const snapshot = event.type === 'changed' ? event.snapshot : undefined;
        if (snapshot?.model.kind !== 'course-v10') return;
        const observedAt = Date.now(), filename = path.join(directory, 'candidates', snapshot.documentId + '-r' + snapshot.revision + '-s' + snapshot.sequence + '.json');
        fs.writeFileSync(filename, JSON.stringify({ observedAt, operationId: event.operationId, snapshot }, (_key, value) => value instanceof Uint8Array ? { __bytes: Buffer.from(value).toString('base64') } : value));
        globalThis.__reuseCandidates.push({ filename, observedAt, documentId: snapshot.documentId, revision: snapshot.revision, sequence: snapshot.sequence });
      });
      host.subscribeSaves(event => { globalThis.__reuseSaves.push({ observedAt: Date.now(), ...event }); fs.appendFileSync(path.join(directory, 'save-events.ndjson'), JSON.stringify(globalThis.__reuseSaves.at(-1)) + '\n'); });
    }, directory);
    await page.evaluate(() => { window.__reuseEvents = []; window.desktopAPI.execution.subscribe(event => window.__reuseEvents.push({ observedAt: Date.now(), ...event })); });
    const assistant = page.getByRole('region', { name: '创作助手', exact: true });
    await assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true }).fill(prompts[task]);
    facts.submittedAt = Date.now(); facts.status = 'running'; await persist();
    await assistant.getByRole('button', { name: '发送', exact: true }).click();
    const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted']);
    let observedRevision = '';
    const capture = async () => {
      facts.events = await page.evaluate(() => window.__reuseEvents);
      const ids = [...new Set(facts.events.map(event => event.runId).filter(Boolean))];
      const runs = await app.evaluate(async ({ app }, ids) => { const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json'); const service = await load('./dist-electron/main/workbench/execution/ExecutionDesktopService.js').executionDesktopService(); return Promise.all(ids.map(runId => service.operate({ type: 'run', runId }))); }, ids);
      facts.runs = runs.filter(Boolean).map(run => { const { selection, ...input } = run.input; return { ...run, input: { ...input, selection: { model: selection.model, parameters: selection.parameters, connection: { id: selection.connection.id, revision: selection.connection.revision, provider: selection.connection.provider, protocol: selection.connection.protocol, auth: { kind: selection.connection.auth.kind } } } } }; });
      const observed = await app.evaluate(() => ({ candidates: globalThis.__reuseCandidates, saves: globalThis.__reuseSaves }));
      facts.candidates = observed.candidates; facts.saveEvents = observed.saves;
      const last = observed.candidates.at(-1), revision = last ? last.documentId + ':' + last.revision + ':' + last.sequence : '';
      if (revision && revision !== observedRevision) {
        observedRevision = revision; const filename = path.join(directory, 'candidate-' + last.revision + '-' + last.sequence + '.png');
        try { await screenshot(page, filename); (facts.renderObservations ??= []).push({ ...last, screenshot: filename, screenshotObservedAt: Date.now(), qualification: 'unreviewed; a snapshot/write time is not first qualified render' }); }
        catch (error) { (facts.observerErrors ??= []).push(String(error)); }
      }
      await persist(); return facts.runs.length && facts.runs.every(run => terminal.has(run.status) && run.requests.every(request => request.state !== 'sending') && run.tools.every(tool => !['pending', 'executing'].includes(tool.state)));
    };
    let settled = false;
    while (Date.now() - facts.submittedAt < 900000) { if (await capture()) { settled = true; break; } await new Promise(resolve => setTimeout(resolve, 1000)); }
    if (!settled) { await page.evaluate(async ids => Promise.all(ids.map(id => window.desktopAPI.execution.stop(id))), facts.runs.map(run => run.runId)); await capture(); throw Error('Explicit 15-minute observation budget reached; stopped, no automatic retry'); }
    for (const run of facts.runs) { assert.equal(run.input.selection.model, 'gpt-6-luna'); assert.equal(run.input.selection.parameters?.reasoning?.effort, effort); assert.equal(run.input.selection.connection.protocol, 'chatgpt-responses'); assert.equal(run.input.selection.connection.auth.kind, 'oauth'); }
    facts.modelTerminalObservedAt = Date.now(); facts.status = facts.runs[0].status;
    const requests = facts.runs.flatMap(run => run.requests), toolCalls = facts.runs.flatMap(run => run.tools);
    facts.cost = { requests: requests.length, tools: toolCalls.length, failedRequests: requests.filter(request => request.state === 'failed').length, toolErrors: toolCalls.filter(tool => tool.result?.kind === 'error').length,
      usage: Object.fromEntries(['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens'].map(key => { const known = requests.filter(request => Number.isFinite(request.usage?.[key])); return [key, { knownSubtotal: known.length ? known.reduce((sum, request) => sum + request.usage[key], 0) : null, knownRequests: known.length, totalRequests: requests.length, complete: known.length === requests.length }]; })),
      boundary: 'Provider-reported counters, no monetary cost inferred. Full requests/tools/events retain failed attempts, actual timing and discovery/read costs. Visual qualification/save/cold acceptance are separate.' };
    await screenshot(page, path.join(directory, 'model-ended.png'));
    facts.files = (await fs.readdir(workspace)).filter(name => /\.(glx|html)$/.test(name));
    for (const name of facts.files) { const bytes = await fs.readFile(path.join(workspace, name)); await fs.writeFile(path.join(directory, 'model-original-' + name), bytes); }
    const glx = facts.files.find(name => name.endsWith('.glx'));
    const interact = async phase => {
      for (const frame of page.frames()) {
        const range = frame.locator('input[type=range]').first(); if (!await range.count() || !await range.isVisible()) continue;
        const values = [];
        for (const key of ['Home', 'End']) { await range.focus(); await range.press(key); await page.waitForTimeout(150); values.push({ key, value: await range.inputValue(), text: await frame.locator('body').innerText() }); }
        const box = await range.boundingBox(); if (box) { await page.mouse.click(box.x + box.width * 0.4, box.y + box.height / 2); await page.waitForTimeout(150); values.push({ pointerFraction: 0.4, value: await range.inputValue(), text: await frame.locator('body').innerText() }); }
        await screenshot(page, path.join(directory, phase + '-interaction.png'));
        return { observedAt: Date.now(), control: await range.evaluate(input => ({ min: input.min, max: input.max, step: input.step })), values, actualKeyboardAndPointer: true };
      }
      return { observedAt: Date.now(), status: 'no-visible-range-control', quality: 'not qualified by this observer' };
    };
    if (glx) {
      await m20Row(page, glx).dblclick();
      const editor = page.locator('.course-editor-frame').filter({ visible: true }).first(); await editor.waitFor();
      const id = await editor.getAttribute('data-document-id'), hot = await page.evaluate(id => window.desktopAPI.documents.read(id), id);
      facts.modelSaved = { filename: glx, dirty: hot.dirty, observedAt: Date.now(), sha256: sha(await fs.readFile(path.join(workspace, glx))) };
      if (hot.dirty) { facts.posteriorSaveStartedAt = Date.now(); await page.keyboard.press('Control+s'); for (let i = 0; i < 100; i++) { if (!(await page.evaluate(id => window.desktopAPI.documents.read(id), id)).dirty) break; await page.waitForTimeout(100); } facts.posteriorSaveObservedAt = Date.now(); }
      const saved = await page.evaluate(id => window.desktopAPI.documents.read(id), id); assert.equal(saved.dirty, false); facts.savedModelSha256 = sha(JSON.stringify(saved.model));
      const runButton = editor.getByRole('button', { name: '试运行', exact: true }); if (await runButton.count()) await runButton.click();
      facts.hotInteraction = await interact('hot');
    }
    facts.ownerVerification = await app.evaluate(async () => globalThis.__guolingVerifyOAuthAcceptanceOwner());
    await closeM20(app); app = undefined;
    if (glx) {
      app = await _electron.launch({ cwd: carrier, executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [carrier, '--user-data-dir=' + profile], env });
      page = await app.firstWindow(); await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, callback) => callback({ cancel: true }))); await page.context().setOffline(true);
      await chooseM20Workspace(app, page, workspace); await m20Row(page, glx).dblclick();
      const editor = page.locator('.course-editor-frame').filter({ visible: true }).first(); await editor.waitFor();
      const id = await editor.getAttribute('data-document-id'), cold = await page.evaluate(id => window.desktopAPI.documents.read(id), id);
      facts.cold = { pid: app.process().pid, observedAt: Date.now(), modelSha256: sha(JSON.stringify(cold.model)), dirty: cold.dirty, appHttpAndChromiumOffline: true, hostNetworkDisabled: false };
      assert.notEqual(facts.cold.pid, facts.runtime.pid); assert.equal(facts.cold.modelSha256, facts.savedModelSha256); assert.equal(cold.dirty, false);
      const runButton = editor.getByRole('button', { name: '试运行', exact: true }); if (await runButton.count()) await runButton.click();
      facts.coldInteraction = await interact('cold'); await closeM20(app); app = undefined;
    }
    facts.firstQualified = { observedAt: null, status: 'pending independent review of exact candidate screenshots and hot/cold values', modelEndIsNotQualification: true };
  } catch (error) { facts.status = 'failed'; facts.failure = String(error); process.exitCode = 1; }
  finally {
    if (gatewayHost) await gatewayHost.stop().catch(error => { facts.stopFailure = String(error); });
    if (app) { await app.evaluate(async () => { const verify = globalThis.__guolingVerifyOAuthAcceptanceOwner; if (verify) await verify(); }).catch(error => { facts.ownerVerificationFailure = String(error); }); await app.close().catch(() => {}); }
    facts.finishedAt = Date.now(); await persist(); console.log(JSON.stringify({ evidence: path.join(directory, 'evidence.json'), status: facts.status, failure: facts.failure, cost: facts.cost }));
  }
}

async function verifyUi() {
  const filename = path.resolve(option('evidence', ''));
  const original = JSON.parse(await fs.readFile(filename, 'utf8')), directory = path.dirname(filename);
  assert(original.status === 'completed' && original.modelSaved?.filename, 'Use the exact completed model artifact');
  const workspace = path.join(directory, 'workspace'), profile = path.join(directory, 'profile'), glx = original.modelSaved.filename;
  const facts = { mode, modelCalls: 0, startedAt: Date.now(), originalEvidence: filename, status: 'running', artifactSha256Before: sha(await fs.readFile(path.join(workspace, glx))) };
  const output = path.join(directory, 'zero-model-ui-review.json');
  let app;
  try {
    const { _electron } = await import('@playwright/test');
    const { chooseM20Workspace, closeM20, m20Row } = await import(pathToFileURL(path.join(root, 'tests/e2e/helpers/g20M20Harness.ts')).href);
    const env = { ...process.env, VITE_DEV_SERVER_URL: '', COURSEWARE_E2E_BACKGROUND: '0' };
    for (const key of ['ELECTRON_RUN_AS_NODE', 'TEAMOROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'GUOLING_GPT_OAUTH_OWNER_PROFILE']) delete env[key];
    app = await _electron.launch({ cwd: carrier, executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [carrier, '--user-data-dir=' + profile], env });
    const page = await app.firstWindow(); page.setDefaultTimeout(15000);
    facts.runtime = await app.evaluate(({ app, BrowserWindow, session }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json');
      session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, callback) => callback({ cancel: true }));
      BrowserWindow.getAllWindows()[0]?.setContentSize(1600, 1000);
      return { pid: process.pid, build: load('./dist-electron/main/build-info.json'), userData: app.getPath('userData') };
    });
    assert.equal(facts.runtime.build.buildId, original.runtime.build.buildId, 'Review the same frozen product runtime');
    await page.context().setOffline(true); await chooseM20Workspace(app, page, workspace); await m20Row(page, glx).dblclick();
    const editor = page.locator('.course-editor-frame').filter({ visible: true }).first(); await editor.waitFor();
    const id = await editor.getAttribute('data-document-id'), snapshot = await page.evaluate(id => window.desktopAPI.documents.read(id), id);
    facts.document = { modelSha256: sha(JSON.stringify(snapshot.model)), dirty: snapshot.dirty, revision: snapshot.revision };
    assert.equal(facts.document.modelSha256, original.savedModelSha256); assert.equal(snapshot.dirty, false);
    const runButton = editor.getByRole('button', { name: '试运行', exact: true }); await runButton.click();
    for (let i = 0; i < 20 && await runButton.getAttribute('aria-pressed') !== 'true'; i++) await page.waitForTimeout(50);
    facts.editorRunMode = { ariaPressed: await runButton.getAttribute('aria-pressed'), authorHitPlanes: await editor.locator('[data-slide-authoring-hit-plane]').count() };
    await editor.getByRole('button', { name: '整课预览', exact: true }).click();
    const host = page.getByTestId('course-preview-host'); await host.waitFor(); await page.waitForTimeout(300);
    let active;
    for (const frame of page.frames()) { const range = frame.locator('input[type=range]').first(); if (await range.count() && await range.isVisible()) active = { frame, range }; }
    assert(active, 'Actual preview contains the range'); const { frame, range } = active;
    const read = async () => ({ observedAt: Date.now(), value: await range.inputValue(), text: await frame.locator('body').innerText(), geometry: await frame.evaluate(() => ({ viewport: { width: innerWidth, height: innerHeight }, scroll: { width: document.body.scrollWidth, height: document.body.scrollHeight }, readouts: [...document.querySelectorAll('strong')].map(el => ({ text: el.textContent, rect: el.getBoundingClientRect().toJSON(), fullyWithinSourceViewport: el.getBoundingClientRect().bottom <= innerHeight })), cursor: [...document.querySelectorAll('#dotIn,#dotOut')].map(el => ({ id: el.id, cx: el.getAttribute('cx'), cy: el.getAttribute('cy') })) })) });
    await range.focus(); await range.press('Home'); await range.press('ArrowRight'); await range.press('ArrowRight'); await page.waitForTimeout(100);
    facts.keyboardMiddle = await read(); assert.equal(facts.keyboardMiddle.value, '2'); assert(facts.keyboardMiddle.text.includes('14时 · 29°C') && facts.keyboardMiddle.text.includes('14时 · 35°C') && facts.keyboardMiddle.text.includes('+6°C'));
    const local = await range.evaluate(input => ({ rect: input.getBoundingClientRect().toJSON(), value: Number(input.value), min: Number(input.min), max: Number(input.max) }));
    const transform = async point => { for (let current = frame; current.parentFrame(); current = current.parentFrame()) { const owner = await current.frameElement(); const box = await owner.evaluate(el => ({ rect: el.getBoundingClientRect().toJSON(), width: el.clientWidth, height: el.clientHeight })); point = { x: box.rect.x + point.x * box.rect.width / box.width, y: box.rect.y + point.y * box.rect.height / box.height }; } return point; };
    const from = await transform({ x: local.rect.x + 8 + (local.rect.width - 16) * 0.4, y: local.rect.y + local.rect.height / 2 });
    const to = await transform({ x: local.rect.x + 8 + (local.rect.width - 16) * 0.6, y: local.rect.y + local.rect.height / 2 });
    await range.evaluate(input => { window.__reusePointerEvents = []; for (const type of ['pointerdown', 'pointermove', 'pointerup', 'input', 'change']) input.addEventListener(type, event => window.__reusePointerEvents.push({ type, isTrusted: event.isTrusted, value: input.value, clientX: event.clientX ?? null })); });
    await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 12 }); await page.mouse.up(); await page.waitForTimeout(100);
    facts.pointerMiddle = { from, to, actual: await read(), events: await frame.evaluate(() => window.__reusePointerEvents) };
    facts.pointerMiddle.passed = facts.pointerMiddle.actual.value === '3' && facts.pointerMiddle.actual.text.includes('15时 · 29°C') && facts.pointerMiddle.actual.text.includes('15时 · 34°C') && facts.pointerMiddle.actual.text.includes('+5°C');
    const screenshotPath = path.join(directory, 'cold-full-preview.png'); await screenshot(page, screenshotPath); facts.screenshot = { path: screenshotPath, observedAt: Date.now(), sourceUnmodified: true };
    const session = await page.context().newCDPSession(page), clip = await host.boundingBox();
    if (clip) { const captured = await session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip: { ...clip, scale: 1 } }); await fs.writeFile(path.join(directory, 'cold-source-frame.png'), Buffer.from(captured.data, 'base64')); facts.sourceFrameScreenshot = path.join(directory, 'cold-source-frame.png'); }
    await session.detach(); facts.artifactSha256After = sha(await fs.readFile(path.join(workspace, glx))); assert.equal(facts.artifactSha256After, facts.artifactSha256Before);
    facts.status = 'observed-without-model-or-artifact-edit'; await closeM20(app); app = undefined;
  } catch (error) { facts.status = 'failed'; facts.failure = String(error); process.exitCode = 1; }
  finally { if (app) await app.close().catch(() => {}); facts.finishedAt = Date.now(); await json(output, facts); console.log(JSON.stringify({ evidence: output, status: facts.status, failure: facts.failure, pointerPassed: facts.pointerMiddle?.passed })); }
}

async function measure() {
  const filename = path.resolve(option('evidence', '')); assert(filename.endsWith('evidence.json'), 'Select retained evidence');
  const facts = JSON.parse(await fs.readFile(filename, 'utf8')), directory = path.dirname(filename);
  const runs = [...new Map((facts.runs ?? []).map(run => [run.runId, run])).values()];
  const marks = [], traceFiles = new Set();
  for (const run of runs) {
    const trace = path.join(directory, 'profile/workbench-v2/events', sha(run.input.conversationId), 'timing', sha(run.input.taskId) + '.json.ndjson');
    if (traceFiles.has(trace) || !existsSync(trace)) continue; traceFiles.add(trace);
    for (const line of (await fs.readFile(trace, 'utf8')).trim().split(/\r?\n/).filter(Boolean)) {
      const stored = JSON.parse(line); assert.equal(sha(stored.payload), stored.sha256, 'Timing trace checksum'); marks.push(JSON.parse(stored.payload));
    }
  }
  const elapsed = (start, end) => start && end && start.clockInstanceId === end.clockInstanceId ? end.monotonicMs - start.monotonicMs : null;
  const toolTimes = runs.flatMap(run => run.tools.map(tool => {
    const own = marks.filter(mark => mark.runId === run.runId && mark.toolCallId === tool.callId), start = own.find(mark => mark.stage === 'tool.started'), end = own.findLast(mark => mark.stage === 'tool.finished');
    return { runId: run.runId, callId: tool.callId, name: tool.call.name, elapsedMs: elapsed(start, end), inputBytes: Buffer.byteLength(JSON.stringify(tool.call.input)), resultBytes: Buffer.byteLength(JSON.stringify(tool.result ?? null)), state: tool.state,
      failed: tool.result?.kind === 'error' || tool.result?.kind === 'read' && ['not_committed', 'unknown'].includes(tool.result.data?.commit) || tool.result?.kind === 'document-operation' && !['applied', 'unchanged'].includes(tool.result.result?.status) };
  }));
  const requests = runs.flatMap(run => run.requests), sum = rows => rows.reduce((n, value) => n + value, 0);
  const counters = Object.fromEntries(['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens'].map(key => { const known = requests.filter(request => Number.isFinite(request.usage?.[key])); return [key, { knownSubtotal: known.length ? sum(known.map(request => request.usage[key])) : null, knownRequests: known.length, totalRequests: requests.length, complete: known.length === requests.length }]; }));
  const byTool = Object.fromEntries([...new Set(toolTimes.map(tool => tool.name))].map(name => { const own = toolTimes.filter(tool => tool.name === name), known = own.filter(tool => tool.elapsedMs !== null); return [name, { count: own.length, failed: own.filter(tool => tool.failed).length, elapsedMsKnown: sum(known.map(tool => tool.elapsedMs)), timedCalls: known.length, inputBytes: sum(own.map(tool => tool.inputBytes)), resultBytes: sum(own.map(tool => tool.resultBytes)) }]; }));
  const result = { evidence: filename, evidenceSha256: sha(await fs.readFile(filename)), label: facts.label, task: facts.task, effort: facts.effort, promptSha256: facts.promptSha256, build: facts.runtime?.build ?? facts.build, asset: facts.asset,
    observerStatus: facts.status, observerFailure: facts.failure ?? null, runs: runs.map(run => { const own = marks.filter(mark => mark.runId === run.runId), start = own.find(mark => mark.stage === 'submit.received') ?? marks.find(mark => mark.taskId === run.input.taskId && mark.stage === 'submit.received'), end = own.findLast(mark => mark.stage === 'run.ended'); return { runId: run.runId, status: run.status, model: run.input.selection.model, actualModels: [...new Set(run.requests.map(request => request.actualModel).filter(Boolean))], runEndedAt: end?.wallTimeMs ?? null, submittedToRunEndedMs: elapsed(start, end), fallbackCreatedToUpdatedMs: run.updatedAt - run.createdAt }; }),
    requests: requests.length, auxiliaryRequests: requests.filter(request => request.kind).map(request => ({ requestId: request.requestId, kind: request.kind })), failedRequests: requests.filter(request => request.state === 'failed').length,
    usage: counters, payloadBytes: sum(requests.map(request => request.payload?.serializedBytes ?? 0)), firstEventWaitMsKnown: sum(requests.map(request => request.firstEventWaitMs ?? 0)), firstContentWaitMsKnown: sum(requests.map(request => request.firstContentWaitMs ?? 0)),
    tools: toolTimes.length, toolErrors: toolTimes.filter(tool => tool.failed).length, byTool, toolTimes, traceFiles: [...traceFiles], timingMarks: marks.length,
    naturalSearches: runs.flatMap(run => run.tools.filter(tool => tool.call.name === 'asset.search').map(tool => ({ input: tool.call.input, result: tool.result }))), adoptionCount: toolTimes.filter(tool => tool.name === 'asset.use' && !tool.failed).length,
    modelSaved: facts.modelSaved, posteriorSaveStartedAt: facts.posteriorSaveStartedAt ?? null, cold: facts.cold, hotInteraction: facts.hotInteraction, coldInteraction: facts.coldInteraction, firstQualified: facts.firstQualified,
    boundary: 'All original attempts retained. Real provider usage is not currency. Tool times use same-clock Main tool.started/finished marks; missing time is null. First-content wait includes upstream wait/generation and is not pure network latency. Run end, saved artifact, interactive/visual qualification and cold acceptance remain distinct.' };
  await json(path.join(directory, 'metrics.json'), result);
  console.log(JSON.stringify({ metrics: path.join(directory, 'metrics.json'), requests: result.requests, tools: result.tools, errors: result.toolErrors, usage: result.usage, adoption: result.adoptionCount }));
}

await fs.mkdir(base, { recursive: true });
if (mode === 'freeze') await freeze(); else if (mode === 'gateway') await gateway(); else if (mode === 'model') await model(); else if (mode === 'measure') await measure(); else if (mode === 'verify-ui') await verifyUi(); else throw Error('Unknown mode');
