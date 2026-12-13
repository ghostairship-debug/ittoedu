import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { withOfficialHost } from '../src/gateway.mjs';

const { values } = parseArgs({ options: {
  manifest: { type: 'string' }, html: { type: 'string' }, glx: { type: 'string' }, out: { type: 'string' },
  chromium: { type: 'string' }, mode: { type: 'string' }, port: { type: 'string' },
} });
assert(values.manifest, 'Supply --manifest <assembly manifest.json>');
const mode = values.mode ?? 'both';
assert(['both', 'browser', 'edit'].includes(mode), '--mode accepts both, browser, or edit');
const manifestPath = path.resolve(values.manifest);
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const output = path.resolve(values.out ?? 'output/blue-slides-20261121/validation');
await mkdir(output, { recursive: true });
const evidence = await mkdtemp(path.join(output, 'run-'));
const reportFile = path.join(evidence, 'results.json');
const viewport = { width: 1440, height: 900 };
const pages = manifest.pages.map(page => ({ ...page, key: page.key ?? page.editorialId ?? page.id, surfaceId: page.surfaceId ?? page.formalId }));
assert(pages.length >= 3 && pages.every(page => page.surfaceId && page.path && page.kind === 'slide'), 'Each page must be a real Slide');
assert.equal(new Set(pages.map(page => page.surfaceId)).size, pages.length);
const byKey = new Map(pages.map(page => [page.key, page]));
for (const key of ['surface', 'fish', 'snow']) assert(byKey.has(key), `Missing essential formal page ${key}`);
const partial = pages.length === 3;
const artifactPath = value => (typeof value === 'string' ? value : value?.path);
const html = values.html ?? artifactPath(manifest.artifacts?.offline ?? manifest.exports?.offline);
const glx = values.glx ?? artifactPath(manifest.artifacts?.glx ?? manifest.saved);
const report = { status: 'running', manifest: manifestPath, mode, partial, viewport,
  pages: pages.map(({ key, surfaceId, path: pagePath }) => ({ key, surfaceId, path: pagePath })), browser: {}, edit: {} };
const save = () => writeFile(reportFile, JSON.stringify(report, null, 2) + '\n');
console.log('EVIDENCE', reportFile);

const stageSelector = '[data-blue-world]';
const byAction = action => `[data-action="${action}"]`;
const selected = key => `[data-blue-jump="${key}"]`;
const localTarget = selector => `html[data-blue-local-input] ${selector}`;
const readStage = world => world.frame.evaluate(() => ({
  ...window.__blueSlidesWorld.read(),
  phase: Number(document.querySelector('[data-blue-world]').dataset.phase),
}));

async function visibleAcross(page, selector) {
  for (const frame of page.frames()) {
    for (const locator of await frame.locator(selector).all().catch(() => [])) {
      if (!await locator.isVisible().catch(() => false)) continue;
      const box = await locator.boundingBox().catch(() => null);
      if (box && box.width > 0 && box.height > 0 && box.x < viewport.width && box.y < viewport.height
        && box.x + box.width > 0 && box.y + box.height > 0) return { locator, frame, box };
    }
  }
}

async function findVisible(page, selector, timeout = 8000) {
  const end = Date.now() + timeout;
  do {
    const found = await visibleAcross(page, selector);
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 30));
  } while (Date.now() < end);
  throw Error(`Missing visible control or image ${selector}`);
}

async function routeLocation(page, key) {
  const expected = byKey.get(key)?.surfaceId;
  assert(expected, `No formal page for ${key}`);
  await page.waitForFunction(id => window.coursePlayer?.navigation.readLocation() === id, expected, { timeout: 10_000 });
  return expected;
}

async function settled(page, world, key) {
  const location = await routeLocation(page, key);
  await world.frame.waitForFunction(expected => {
    const state = window.__blueSlidesWorld?.read();
    const frame = document.querySelector('[data-blue-world]');
    return state?.key === expected && !state.navigating && frame?.isConnected;
  }, key, { timeout: 10_000 });
  const after = await findVisible(page, stageSelector);
  assert.equal(after.frame, world.frame, 'Formal navigation replaced the shared source frame');
  assert(await world.handle.evaluate(node => node.isConnected && node === document.querySelector('[data-blue-world]')),
    'Formal navigation replaced the persistent canvas node');
  return location;
}

async function inspectNativeText(page, key) {
  const objects = await page.evaluate(() => [...document.querySelectorAll('[data-text-component-content]')]
    .filter(content => content.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
    .map(content => {
      const bounds = content.getBoundingClientRect();
      const owner = content.closest('[data-text-component]');
      return {
        text: content.innerText.trim(),
        clipped: owner?.dataset.textOverflow === 'true' || bounds.left < -2 || bounds.top < -2
          || bounds.right > innerWidth + 2 || bounds.bottom > innerHeight + 2,
      };
    }));
  assert(objects.filter(object => object.text).length >= 2, `Missing separately editable displayed topic and body in ${key}`);
  assert.deepEqual(objects.filter(object => object.clipped), [], `Visibly cropped native text in ${key}`);
  report.browser.nativeText[key] = objects.map(object => object.text);
  return objects;
}

async function click(page, selector) {
  const { locator } = await findVisible(page, selector);
  await locator.click({ timeout: 10_000 });
}

async function transition(page, world, control, key, shot) {
  const before = await readStage(world);
  const from = page.evaluate(() => window.coursePlayer.navigation.readLocation());
  const button = await findVisible(page, control);
  const midpoint = shot && world.frame.waitForFunction(target => {
    const node = document.querySelector('[data-blue-world]');
    return node?.dataset.target === target && Number(node.dataset.phase) >= 0.25 && Number(node.dataset.phase) <= 0.58;
  }, key, { timeout: 6000 });
  const midCapture = midpoint && midpoint.then(async proof => {
    await proof.dispose();
    const state = await readStage(world);
    const location = await page.evaluate(() => window.coursePlayer.navigation.readLocation());
    await page.screenshot({ path: path.join(evidence, `${shot}-middle.png`), timeout: 10_000 });
    return { state, location };
  });
  const clicked = button.locator.click({ timeout: 10_000 });
  const middle = midCapture ? (await Promise.all([clicked, midCapture]))[1] : (await clicked, null);
  const location = await settled(page, world, key);
  const after = await readStage(world);
  if (shot) {
    assert(middle.state.phase > 0 && middle.state.phase < 1, 'No moving transition state was observed');
    assert(middle.state.depth !== before.depth && middle.state.depth !== after.depth,
      'The captured middle of the transition lacked an intermediate camera depth');
    assert([await from, location].includes(middle.location), 'Transition skipped to an unrelated formal page');
    await page.screenshot({ path: path.join(evidence, `${shot}-settled.png`) });
  }
  report.browser.transitions.push({ control, from: await from, to: key, before: before.depth, middle, after: after.depth, location });
}

async function setRange(page, action, key) {
  const { locator } = await findVisible(page, `input${byAction(action)}`);
  await locator.press(key);
  return Number(await locator.inputValue());
}

async function setMiddleLight(page, action) {
  await setRange(page, action, 'Home');
  let value;
  for (let index = 0; index < 6; index++) value = await setRange(page, action, 'PageUp');
  assert(value > 20 && value < 90, `${action} did not respond to keyboard steps`);
  return value / 100;
}

async function waitForWorld(world, expression, argument) {
  const result = await world.frame.waitForFunction(expression, argument, { timeout: 8000 });
  await result.dispose();
  return readStage(world);
}

async function fishExperiment(page, world) {
  const initial = (await readStage(world)).fish.angle;
  const drag = await findVisible(page, localTarget('[data-blue-fish-input]'));
  const x = drag.box.x + drag.box.width * 0.24;
  const y = drag.box.y + drag.box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + drag.box.width * 0.34, y, { steps: 9 });
  await page.mouse.up();
  const dragged = await waitForWorld(world, angle => window.__blueSlidesWorld.read().fish.angle > angle + 0.4, initial);
  const angle = await setRange(page, 'fish.angle', 'End');
  assert.equal(angle, 100, 'The audience can turn the same fish to its ventral side');
  const middleLight = await setMiddleLight(page, 'fish.top');
  await setRange(page, 'fish.belly', 'Home');
  const dark = await waitForWorld(world, value => {
    const fish = window.__blueSlidesWorld.read().fish;
    return fish.angle > 0.95 && Math.abs(fish.top - value) < 0.01 && fish.belly < 0.01;
  }, middleLight);
  await page.waitForTimeout(240);
  await page.screenshot({ path: path.join(evidence, 'fish-dark-outline.png') });
  await setRange(page, 'fish.belly', 'End');
  const bright = await waitForWorld(world, () => window.__blueSlidesWorld.read().fish.belly > 0.99);
  await page.waitForTimeout(240);
  await page.screenshot({ path: path.join(evidence, 'fish-bright-outline.png') });
  await setMiddleLight(page, 'fish.belly');
  const matched = await waitForWorld(world, value => Math.abs(window.__blueSlidesWorld.read().fish.belly - value) < 0.01, middleLight);
  assert.equal(dark.fish.top, matched.fish.top, 'Belly light changed the independent background source');
  assert.equal(bright.fish.top, matched.fish.top, 'Changing belly light past the match changed the background source');
  assert.equal(dark.fish.angle, matched.fish.angle, 'Belly light changed the viewing angle');
  await click(page, byAction('fish.record'));
  const logged = await waitForWorld(world, () => Boolean(window.__blueSlidesWorld.read().journal.fish));
  await page.waitForTimeout(240);
  await page.screenshot({ path: path.join(evidence, 'fish-counterillumination-matched.png') });
  report.browser.fish = { angleBeforeDrag: initial, angleAfterDrag: dragged.fish.angle,
    dark: dark.fish, bright: bright.fish, matched: matched.fish, log: logged.journal.fish };
}

async function trackSnow(page, world) {
  const pause = byAction('snow.pause');
  await click(page, localTarget('[data-blue-particle]'));
  await click(page, '[data-fate="sink"]');
  await click(page, pause);
  const departed = await waitForWorld(world, () => {
    const snow = window.__blueSlidesWorld.read().snow;
    return snow.paused && Boolean(snow.id);
  });
  const away = partial ? 'fish' : 'vent';
  await transition(page, world, selected(away), away, partial ? '03-return-to-fish' : undefined);
  if (partial) {
    assert.deepEqual((await readStage(world)).fish, report.browser.fish.matched, 'Fish observation was lost after navigating to another formal page');
  }
  await transition(page, world, selected('snow'), 'snow');
  const returned = await readStage(world);
  assert.equal(returned.snow.id, departed.snow.id, 'The subject changed after leaving its formal page');
  assert.equal(returned.snow.choice, departed.snow.choice);
  assert.equal(returned.snow.progress, departed.snow.progress, 'Paused track advanced after navigating away');
  assert(returned.snow.paused, 'Pause was lost while navigating');
  await click(page, pause);
  const finished = await waitForWorld(world, () => {
    const state = window.__blueSlidesWorld.read();
    return state.snow.finished && Boolean(state.journal.snow?.length || state.journal.snow?.sink);
  });
  await page.screenshot({ path: path.join(evidence, 'snow-recorded.png') });
  report.browser.snow = { departed: departed.snow, returned: returned.snow, finished: finished.snow, log: finished.journal.snow };
}

async function archivesAndEvidence(page, world) {
  await transition(page, world, selected('vent'), 'vent');
  await inspectNativeText(page, 'vent');
  await click(page, '[data-vent-step="2"]');
  await waitForWorld(world, () => window.__blueSlidesWorld.read().vent.step === 2);
  await transition(page, world, '[data-go="smoker"]', 'smoker', '04-plume-to-archive');
  await inspectNativeText(page, 'smoker');
  const photo = page.locator('img:visible').filter({ visible: true });
  await photo.first().waitFor({ timeout: 8000 });
  await page.waitForFunction(() => [...document.querySelectorAll('img')]
    .some(node => node.checkVisibility() && node.complete && node.naturalWidth), undefined, { timeout: 8000 });
  const imageFacts = await photo.evaluateAll(images => images.filter(image => image.complete && image.naturalWidth)
    .map(image => ({ width: image.naturalWidth, height: image.naturalHeight, alt: image.alt })));
  assert(imageFacts.length, 'The formal black smoker page has no decoded native photograph');
  await click(page, byAction('vent.record'));
  await waitForWorld(world, () => Boolean(window.__blueSlidesWorld.read().journal.plume));

  await transition(page, world, selected('crossota'), 'crossota');
  await inspectNativeText(page, 'crossota');
  const video = await findVisible(page, 'video');
  assert.equal(video.frame, page.mainFrame(), 'Crossota footage must remain an independently editable native media object');
  await page.waitForFunction(() => [...document.querySelectorAll('video')]
    .some(node => node.checkVisibility() && node.videoWidth > 0 && node.readyState >= 1), undefined, { timeout: 8000 });
  const box = await video.locator.boundingBox();
  assert(box);
  await page.mouse.move(box.x + 26, box.y + box.height - 32);
  await page.mouse.click(box.x + 26, box.y + box.height - 32);
  await page.waitForFunction(() => [...document.querySelectorAll('video')]
    .some(node => node.checkVisibility() && node.currentTime > 0.32 && !node.paused), undefined, { timeout: 8000 });
  const media = await video.locator.evaluate(node => ({ width: node.videoWidth, height: node.videoHeight,
    elapsed: node.currentTime, duration: node.duration, muted: node.muted, controls: node.controls }));
  await page.screenshot({ path: path.join(evidence, 'crossota-playing.png') });

  await transition(page, world, selected('evidence'), 'evidence');
  await inspectNativeText(page, 'evidence');
  await click(page, '[name="evidence"][value="sample"]');
  const radio = await findVisible(page, '[name="evidence"][value="sample"]');
  assert(await radio.locator.isChecked());
  const journal = (await readStage(world)).journal;
  assert(journal.fish && journal.plume && (journal.snow?.length || journal.snow?.sink), 'The final journal lost observations made on other slides');
  const displayed = await findVisible(page, '[data-journal]');
  assert.equal(await displayed.locator.locator('li').count(), 3, 'The final handoff did not display all three recorded observations');
  await page.screenshot({ path: path.join(evidence, 'evidence-with-records.png') });
  report.browser.archives = { imageFacts, media };
  report.browser.evidence = { journal, sampleSelected: true };
}

async function verifyBrowser() {
  assert(html, 'No offline delivery in the assembly manifest');
  const file = path.resolve(html);
  const chromiumPath = values.chromium ?? process.env.GUOLING_CHROMIUM_PATH ?? await access(chromium.executablePath())
    .then(() => chromium.executablePath(), () => path.join(process.env.LOCALAPPDATA, 'ms-playwright/chromium-1234/chrome-win64/chrome.exe'));
  const browser = await chromium.launch({ executablePath: chromiumPath, headless: true, args: ['--enable-unsafe-swiftshader'] });
  try {
    const context = await browser.newContext({ viewport, offline: true });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    Object.assign(report.browser, { file, chromium: browser.version(), offline: true, nativeText: {}, transitions: [], errors: [], diagnostics: [], failedRequests: [] });
    page.on('pageerror', error => report.browser.errors.push(error.message));
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type()) && message.text().startsWith('课件诊断')) report.browser.diagnostics.push(message.text());
    });
    page.on('requestfailed', request => {
      const error = request.failure()?.errorText;
      if (error === 'net::ERR_ABORTED' && (request.resourceType() === 'media' || request.url().startsWith('blob:'))) return;
      report.browser.failedRequests.push({ url: request.url().slice(0, 100), error });
    });
    try {
      await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
      await routeLocation(page, 'surface');
      const stage = await findVisible(page, stageSelector);
      const world = { frame: stage.frame, handle: await stage.locator.elementHandle() };
      await settled(page, world, 'surface');
      await world.frame.waitForFunction(() => {
        const canvas = document.querySelector('[data-blue-world]');
        const pixels = canvas?.getContext('2d')?.getImageData(0, 0, canvas.width, 1).data;
        return pixels?.some((value, index) => index % 4 === 1 && value > 145);
      }, undefined, { timeout: 8000 });
      await inspectNativeText(page, 'surface');
      await page.screenshot({ path: path.join(evidence, '00-surface.png') });
      await transition(page, world, '[data-blue-next]', 'fish', '01-surface-to-fish');
      await inspectNativeText(page, 'fish');
      await fishExperiment(page, world);
      await transition(page, world, selected('snow'), 'snow', '02-fish-to-snow');
      await inspectNativeText(page, 'snow');
      await trackSnow(page, world);
      if (!partial) await archivesAndEvidence(page, world);
      assert.deepEqual(report.browser.errors, [], 'Offline playback raised JavaScript errors');
      assert.deepEqual(report.browser.diagnostics.filter(message => /prepare|mount|failed|未能运行/.test(message)), [],
        'An authored component failed to start');
      assert.deepEqual(report.browser.failedRequests, [], 'Offline playback depended on failed requests');
    } catch (error) {
      await page.screenshot({ path: path.join(evidence, 'failure.png'), timeout: 5000 }).catch(() => {});
      throw error;
    }
  } finally { await browser.close(); }
}

async function verifyNativeEdit() {
  assert(glx, 'No GLX delivery in the assembly manifest');
  const original = path.resolve(glx);
  const fingerprint = async () => createHash('sha256').update(await readFile(original)).digest('hex');
  const identity = await fingerprint();
  const workspace = path.join(evidence, 'edit-copy');
  await mkdir(workspace, { recursive: true });
  const filename = '深蓝之下-原生编辑验收副本.glx';
  await copyFile(original, path.join(workspace, filename));
  const port = Number(values.port ?? 45611);
  const scene = byKey.get('surface');
  const cover = scene.objects?.find(object => (object.source?.kind ?? object.source?.type ?? object.kind) === 'text'
    && (object.source?.text ?? object.text)?.trim() === '深蓝之下');
  const title = cover?.source?.label ?? cover?.label ?? '主标题';
  const replacement = '深蓝校样';
  const saved = await withOfficialHost({ workspace, evidence: path.join(evidence, 'native-save'), port }, async call => {
    const opened = (await call('file.open', { path: filename })).data;
    await call('tools.load', { names: ['project.list', 'project.read', 'text.replace'] });
    const listed = (await call('project.list', { limit: 300 })).data.files;
    const root = listed.find(file => file.path === scene.path);
    assert(root, `Cold reopen omitted formal author page ${scene.path}`);
    const pageDirectory = scene.path.replace(/\.json$/i, '/');
    const titlePath = listed.find(file => file.name === title && file.path.startsWith(pageDirectory)
      && file.path.endsWith('.data.json'))?.path;
    assert(titlePath, `Cold reopen omitted the separately editable native title ${title}`);
    const before = (await call('project.read', { path: titlePath, full: true })).data;
    assert(before.target && before.content.includes('深蓝之下'));
    await call('text.replace', { target: before.target, format: 'text', content: replacement });
    const after = (await call('project.read', { path: titlePath, full: true })).data;
    assert(after.content.includes(replacement), 'Native text edit was not applied');
    const saveReceipt = (await call('file.save', { target: opened.target })).data;
    assert.equal(saveReceipt.dirty, false);
    assert.equal(path.resolve(saveReceipt.path), path.join(workspace, filename));
    return { titlePath, savedRevision: saveReceipt.savedRevision };
  });
  await withOfficialHost({ workspace, evidence: path.join(evidence, 'native-reopen'), port }, async call => {
    const opened = (await call('file.open', { path: filename })).data;
    await call('tools.load', { names: ['project.read', 'view.observe'] });
    const native = (await call('project.read', { path: saved.titlePath, full: true })).data;
    assert(native.content.includes(replacement), 'New profile reverted the saved native edit');
    const observed = (await call('view.observe', { target: opened.target, viewport }, 'edited-native-cover')).data;
    assert.equal(observed.quickFacts.render, 'captured');
    assert(observed.structure.some(line => line.includes(replacement)), 'The altered native title did not appear at playback');
    report.edit = { ...saved, original, copy: path.join(workspace, filename), replacement,
      reopened: opened.documentId, actualRender: observed.quickFacts.render, renderErrors: observed.errors };
  });
  assert.equal(await fingerprint(), identity, 'The immutable original delivery changed while editing a copy');
  report.edit.originalPreserved = true;
}

try {
  if (mode !== 'edit') await verifyBrowser();
  if (mode !== 'browser') await verifyNativeEdit();
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = error.stack ?? String(error);
  throw error;
} finally {
  await save();
}
