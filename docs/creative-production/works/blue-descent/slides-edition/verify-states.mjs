import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { withOfficialHost } from '../src/gateway.mjs';

const { values } = parseArgs({ options: {
  manifest: { type: 'string' }, url: { type: 'string' }, out: { type: 'string' },
  chromium: { type: 'string' }, mode: { type: 'string' }, port: { type: 'string' },
} });
assert(values.manifest, 'Supply --manifest <state edition manifest.json>');
const mode = values.mode ?? 'both';
assert(['both', 'browser', 'edit'].includes(mode), '--mode accepts both, browser, or edit');
const manifestPath = path.resolve(values.manifest);
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const directory = path.resolve(values.out ?? 'output/blue-slides-20261121/state-edition/validation');
await mkdir(directory, { recursive: true });
const evidence = await mkdtemp(path.join(directory, 'run-'));
const viewport = { width: 1440, height: 900 };
const artifact = name => manifest.artifacts?.[name]?.path;
const byKey = new Map(manifest.pages.map(page => [page.key, page]));
const vent = byKey.get('vent');
const judgment = byKey.get('evidence');
const ventBranches = ['seep', 'reaction', 'mix'].map(key => vent.states[key]);
const judgmentBranches = ['question', 'image', 'flow', 'sample'].map(key => judgment.states[key]);
for (const group of [ventBranches, judgmentBranches]) {
  assert(group.every(state => state?.stateId && state.title));
  assert.equal(new Set(group.map(state => state.stateId)).size, group.length, 'Named states require discrete official identities');
}
const report = { status: 'running', manifest: manifestPath, browser: {}, edit: {} };
const reportPath = path.join(evidence, 'results.json');
console.log('EVIDENCE', reportPath);

function stateText(state) {
  const result = state.objects?.filter(object => object.instanceId && object.source?.text);
  assert(result?.length, `No recorded native feedback object for ${state.title}`);
  return result;
}

async function findInFrames(page, selector) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    for (const frame of page.frames()) {
      for (const locator of await frame.locator(selector).all().catch(() => [])) {
        const box = await locator.boundingBox().catch(() => null);
        if (box && box.width && box.height && await locator.isVisible().catch(() => false)) return { frame, locator, box };
      }
    }
    await new Promise(resolve => setTimeout(resolve, 55));
  }
  throw Error(`Missing visible published element ${selector}`);
}

async function click(page, selector) {
  const { box } = await findInFrames(page, selector);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function visit(page, stage, key) {
  await click(page, `nav[data-ready="true"] [data-blue-jump="${key}"]`);
  await page.waitForFunction(id => window.coursePlayer?.navigation.readLocation() === id, byKey.get(key).surfaceId);
  await stage.frame.waitForFunction(target => {
    const state = window.__blueSlidesWorld?.read();
    return state?.key === target && !state.navigating;
  }, key);
  assert.equal((await findInFrames(page, 'canvas[data-blue-world]')).frame, stage.frame,
    'A formal scene move recreated the shared frame');
  assert(await stage.original.evaluate(node => node === document.querySelector('canvas[data-blue-world]')),
    'A formal scene move recreated the shared canvas');
}

const normalize = text => text.replace(/\s+/gu, '');
async function expectState(page, owner, active, alternatives) {
  await page.waitForFunction(({ location, state }) => {
    const port = window.coursePlayer?.navigation;
    return port?.readLocation() === location && port.currentStateId() === state;
  }, { location: owner.surfaceId, state: active.stateId });
  const activeIds = new Set(stateText(active).map(object => object.instanceId));
  const shown = [];
  for (const { instanceId, source } of stateText(active)) {
    const match = page.locator(`[data-compiled-node="${instanceId}"] [data-text-component-content]:visible`).first();
    await match.waitFor({ state: 'visible' });
    const displayed = await match.innerText();
    assert.equal(normalize(displayed), normalize(source.text), `Wrong native feedback for ${active.title}`);
    shown.push(displayed);
  }
  for (const alternative of alternatives.filter(state => state.stateId !== active.stateId)) {
    for (const { instanceId } of stateText(alternative)) {
      if (activeIds.has(instanceId)) continue;
      assert.equal(await page.locator(`[data-compiled-node="${instanceId}"] [data-text-component-content]:visible`).count(), 0,
        `Inactive native feedback from ${alternative.title} remains visible`);
    }
  }
  return { stateId: active.stateId, title: active.title, shown };
}

async function mechanism(stage) {
  return stage.frame.evaluate(() => {
    const world = document.querySelector('canvas[data-blue-world]');
    const sample = document.createElement('canvas');
    sample.width = 160;
    sample.height = 96;
    const context = sample.getContext('2d', { willReadFrequently: true });
    context.drawImage(world, world.width * 0.18, world.height * 0.18, world.width * 0.52, world.height * 0.68, 0, 0, sample.width, sample.height);
    return Array.from(context.getImageData(0, 0, sample.width, sample.height).data);
  });
}

function colourDifference(left, right) {
  let delta = 0;
  for (let i = 0; i < left.length; i += 4) {
    delta += Math.abs(left[i] - right[i]) + Math.abs(left[i + 1] - right[i + 1]) + Math.abs(left[i + 2] - right[i + 2]);
  }
  return delta / (left.length / 4 * 3);
}

async function inspectVent(page, stage, step) {
  const target = ventBranches[step];
  const result = await expectState(page, vent, target, ventBranches);
  await stage.frame.waitForFunction(({ step, expected }) => {
    const world = window.__blueSlidesWorld?.read();
    return world?.formalState === expected && world.vent.step === step;
  }, { step, expected: target.stateId });
  const option = await findInFrames(page, `button[data-vent-step="${step}"]`);
  await option.frame.locator(`button[data-vent-step="${step}"][aria-pressed="true"]`).waitFor({ state: 'visible' });
  return result;
}

async function browserCheck() {
  const url = values.url ?? pathToFileURL(artifact('offline')).href;
  const offline = new URL(url).protocol === 'file:';
  const installedChromium = await access(chromium.executablePath()).then(() => chromium.executablePath(),
    () => path.join(process.env.LOCALAPPDATA, 'ms-playwright/chromium-1234/chrome-win64/chrome.exe'));
  const browser = await chromium.launch({ executablePath: values.chromium ?? process.env.GUOLING_CHROMIUM_PATH ?? installedChromium,
    headless: true, args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport, offline });
  page.setDefaultTimeout(10000);
  Object.assign(report.browser, { url, offline, errors: [], diagnostics: [], failedRequests: [] });
  page.on('pageerror', error => report.browser.errors.push(error.message));
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type()) && message.text().startsWith('课件诊断')) report.browser.diagnostics.push(message.text());
  });
  page.on('requestfailed', request => {
    const error = request.failure()?.errorText;
    if (error === 'net::ERR_ABORTED' && (request.resourceType() === 'media' || request.url().startsWith('blob:'))) return;
    report.browser.failedRequests.push({ error, url: request.url().slice(0, 120) });
  });
  try {
    await page.goto(url, { waitUntil: 'load' });
    const stage = await findInFrames(page, 'canvas[data-blue-world]');
    stage.original = await stage.locator.elementHandle();
    await visit(page, stage, 'vent');
    const canvases = [];
    report.browser.vent = [];
    for (const step of ventBranches.keys()) {
      if (step > 0) await click(page, `button[data-vent-step="${step}"]`);
      report.browser.vent.push(await inspectVent(page, stage, step));
      // The material reveal reaches its final geometry about 590 ms after the state change.
      await page.waitForTimeout(650);
      canvases.push(await mechanism(stage));
      await page.screenshot({ path: path.join(evidence, `vent-${step}.png`) });
    }
    const materialDifferences = canvases.slice(1).map((value, index) => colourDifference(canvases[index], value));
    assert(materialDifferences.every(value => value > 0.25), 'One rendered branch resembles the unchanged shared canvas');
    report.browser.materialDifferences = materialDifferences;
    await visit(page, stage, 'snow');
    await visit(page, stage, 'vent');
    report.browser.ventReturn = await inspectVent(page, stage, 2);

    await click(page, '[data-go="smoker"]');
    await page.waitForFunction(id => window.coursePlayer?.navigation.readLocation() === id, byKey.get('smoker').surfaceId);
    await stage.frame.waitForFunction(() => !window.__blueSlidesWorld?.read().navigating);
    await page.waitForFunction(() => [...document.querySelectorAll('img')].some(img => img.checkVisibility() && img.naturalWidth));
    report.browser.archive = await page.locator('img:visible').evaluateAll(nodes =>
      nodes.filter(node => node.naturalWidth).map(({ naturalWidth, naturalHeight }) => [naturalWidth, naturalHeight]));
    await page.screenshot({ path: path.join(evidence, 'archive.png') });

    await visit(page, stage, 'evidence');
    report.browser.evidence = [await expectState(page, judgment, judgmentBranches[0], judgmentBranches)];
    for (const [index, value] of ['image', 'flow', 'sample'].entries()) {
      const selector = `[name="evidence"][value="${value}"]`;
      await click(page, selector);
      report.browser.evidence.push(await expectState(page, judgment, judgmentBranches[index + 1], judgmentBranches));
      assert(await (await findInFrames(page, selector)).locator.isChecked(), `Chosen option ${value} remains visually unselected`);
      await page.screenshot({ path: path.join(evidence, `evidence-${value}.png`) });
    }
    await visit(page, stage, 'snow');
    await visit(page, stage, 'evidence');
    report.browser.evidenceReturn = await expectState(page, judgment, judgmentBranches[3], judgmentBranches);
    assert.deepEqual(report.browser.errors, []);
    assert.deepEqual(report.browser.diagnostics.filter(message => /prepare|mount|failed|未能运行/.test(message)), []);
    assert.deepEqual(report.browser.failedRequests, []);
  } catch (error) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), timeout: 5000 }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
  }
}

async function boundState(call, state) {
  const page = (await call('project.read', { path: vent.path, full: true }, 'read-owner-page')).data;
  const result = (await call('read', { target: page.target, state: state.stateId }, 'bind-exact-named-state')).data;
  assert(result.target);
  return result.target;
}

async function boundFeedback(call, state, object) {
  const owner = await boundState(call, state);
  const read = (await call('listChildren', { target: owner }, 'list-state-objects')).data;
  const child = read.find(entry => entry.kind === 'course-instance' && entry.label === object.source.label);
  assert(child?.target, `Missing editable native child ${object.source.label} in ${state.title}`);
  return { owner, child: child.target };
}

async function inspectExact(call, target, state, text, tag) {
  const result = (await call('view.observe', { target, viewport }, tag)).data;
  assert.equal(result.identity.stateId, state.stateId, 'Direct Workbench observation opened another branch');
  assert.equal(result.identity.locationId, vent.surfaceId);
  assert.equal(result.quickFacts.render, 'captured');
  const structure = Array.isArray(result.structure) ? result.structure.join('\n') : result.structure;
  assert(normalize(structure).includes(normalize(text)), 'Directly opened state did not render the expected native text');
  return result.identity;
}

async function editCheck() {
  const original = path.resolve(artifact('glx'));
  const originalFingerprint = async () => createHash('sha256').update(await readFile(original)).digest('hex');
  const fingerprint = await originalFingerprint();
  const workspace = path.join(evidence, 'edit-copy');
  await mkdir(workspace, { recursive: true });
  const file = '深蓝之下-命名状态校样.glx';
  const targetCopy = path.join(workspace, file);
  await copyFile(original, targetCopy);
  const state = ventBranches[1];
  const feedback = stateText(state).at(-1);
  const updatedText = '热液校样。海水受热并与岩石反应，携带溶解矿物。';
  const port = Number(values.port ?? 45654);
  const draft = await withOfficialHost({ workspace, evidence: path.join(evidence, 'before-save'), port }, async call => {
    const opened = (await call('file.open', { path: file })).data;
    await call('tools.load', { names: ['project.read', 'text.replace'] });
    const { owner, child } = await boundFeedback(call, state, feedback);
    const initial = await inspectExact(call, owner, state, feedback.source.text, 'direct-reaction-state');
    await call('text.replace', { target: child, format: 'text', content: updatedText }, 'edit-native-state-feedback');
    const saved = (await call('file.save', { target: opened.target })).data;
    assert.equal(saved.dirty, false);
    assert.equal(path.resolve(saved.path), targetCopy);
    return { initial, savedRevision: saved.savedRevision };
  });
  await withOfficialHost({ workspace, evidence: path.join(evidence, 'after-reopen'), port: port + 1 }, async call => {
    await call('file.open', { path: file });
    await call('tools.load', { names: ['project.read'] });
    const { owner, child } = await boundFeedback(call, state, feedback);
    const reread = (await call('read', { target: child }, 'read-edited-native-feedback')).data;
    assert(reread.text.includes(updatedText), 'State text was not saved in the reopened GLX');
    const edited = await inspectExact(call, owner, state, updatedText, 'reopen-direct-reaction-state');
    const neighbor = ventBranches[2];
    const neighborFeedback = stateText(neighbor).at(-1);
    const next = await boundFeedback(call, neighbor, neighborFeedback);
    const unaffected = (await call('read', { target: next.child }, 'neighbor-native-feedback')).data;
    assert(unaffected.text.includes(neighborFeedback.source.text), 'The edit leaked into the adjacent formal state');
    report.edit = { ...draft, edited, updatedText, copy: targetCopy, original, neighborPreserved: true };
  });
  assert.equal(await originalFingerprint(), fingerprint, 'The delivery was modified while editing its isolated copy');
  report.edit.originalPreserved = true;
}

const checks = [
  ...(mode === 'edit' ? [] : [browserCheck()]),
  ...(mode === 'browser' ? [] : [editCheck()]),
];
const outcomes = await Promise.allSettled(checks);
const failures = outcomes.filter(result => result.status === 'rejected').map(result => result.reason);
report.status = failures.length ? 'failed' : 'passed';
if (failures.length) report.errors = failures.map(error => error.stack ?? String(error));
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
if (failures.length) throw new AggregateError(failures, 'Named-state acceptance failed');
