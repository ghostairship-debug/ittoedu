import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { withOfficialHost } from '../src/gateway.mjs';

const [receiptPath, executablePath] = process.argv.slice(2);
assert(receiptPath, 'Usage: node verify-delivery.mjs <assembly delivery.json> [Chromium executable]');
const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
const evidence = await mkdtemp(path.join(receipt.run, 'acceptance-'));
const results = { formats: {}, coldGlx: null };
const browser = await chromium.launch({ headless: true, executablePath });

async function findAuthorDocument(page) {
  const deadline = Date.now() + 12000;
  do {
    for (const frame of page.frames()) {
      if (await frame.locator('#dive-depth').count()) return frame;
    }
    await page.waitForTimeout(150);
  } while (Date.now() < deadline);
  throw new Error('The authored dive did not mount.');
}

async function measure(frame) {
  return frame.evaluate(() => ({ width: innerWidth, height: innerHeight, scrollHeight: document.scrollingElement.scrollHeight,
    pageWidth: document.scrollingElement.scrollWidth, position: scrollY,
    stage: document.querySelector('#stage').getBoundingClientRect().toJSON(),
    fontSans: document.fonts.check('500 24px "Dive Sans"', '深蓝之下'),
    fontSerif: document.fonts.check('500 24px "Dive Serif"', '深蓝之下'),
  }));
}

async function checkPlayback(label, file) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, offline: true });
  const page = await context.newPage();
  const errors = [];
  const external = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/^https?:/.test(request.url())) external.push(request.url());
  });
  try {
    await page.goto(pathToFileURL(file).href, { waitUntil: 'domcontentloaded' });
    const frame = await findAuthorDocument(page);
    await frame.waitForFunction(() => document.querySelector('#surface-photo').naturalWidth > 0);
    await frame.evaluate(() => document.fonts.ready);
    const desktop = await measure(frame);
    assert.equal(desktop.width, 1440);
    assert(desktop.scrollHeight > desktop.height);
    assert(desktop.pageWidth <= desktop.width + 1);
    assert(desktop.fontSans && desktop.fontSerif);
    assert.deepEqual(await frame.locator('#dive-scale-labels span').allTextContents(), ['0', '1000', '2000', '3000', '4000 m']);
    await page.screenshot({ path: path.join(evidence, `${label}-surface.png`) });
    const sound = frame.locator('#sound-toggle');
    assert.equal(await sound.getAttribute('aria-pressed'), 'false');
    await sound.click();
    await frame.locator('#sound-toggle[aria-pressed="true"]').waitFor();

    const waitChapter = chapter => frame.locator(`#stage[data-chapter="${chapter}"]`).waitFor({ timeout: 6000 });
    const jump = async chapter => {
      await frame.locator(`.chapter-nav a[data-jump="${chapter}"]`).click();
      await waitChapter(chapter);
    };

    await frame.locator('.primary-action').click();
    await waitChapter('fish');
    await frame.waitForFunction(() => document.querySelector('#depth-number').textContent === '0600');
    const fish = frame.locator('#fish-angle');
    const initialAngle = await fish.inputValue();
    const dragTarget = frame.locator('#fish-target');
    await dragTarget.waitFor({ state: 'visible' });
    const dragBox = await dragTarget.boundingBox();
    assert(dragBox);
    const dragStart = { x: dragBox.x + dragBox.width * 0.45, y: dragBox.y + dragBox.height * 0.45 };
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down();
    await page.mouse.move(dragStart.x + dragBox.width * 0.23, dragStart.y, { steps: 8 });
    await page.mouse.up();
    assert.notEqual(await fish.inputValue(), initialAngle, 'Dragging the persistent viewport rotates the observed fish.');
    await fish.press('End');
    assert.equal(await fish.inputValue(), '100');
    const belly = frame.locator('#belly-light');
    const readout = frame.locator('#fish-readout');
    assert.equal(await belly.inputValue(), '12');
    assert.match(await readout.innerText(), /偏暗/);
    await belly.focus();
    for (let step = 12; step < 58; step++) await page.keyboard.press('ArrowRight');
    assert.equal(await belly.inputValue(), '58');
    assert.match(await readout.innerText(), /亮度接近/);
    await page.waitForTimeout(260);
    await page.screenshot({ path: path.join(evidence, `${label}-fish.png`) });
    await belly.press('End');
    assert.equal(await belly.inputValue(), '100');
    assert.match(await readout.innerText(), /更亮/);
    await frame.locator('#record-fish').click();
    assert.equal(await frame.locator('#log-count').innerText(), '1');

    await jump('snow');
    await frame.locator('#track-snow').click();
    const sink = frame.locator('[data-fate="sink"]');
    await sink.click();
    assert.equal(await sink.getAttribute('aria-pressed'), 'true');
    await frame.locator('#pause-snow').click();
    await jump('fish');
    await jump('snow');
    assert.equal(await sink.getAttribute('aria-pressed'), 'true', 'The route retains the selected particle fate.');
    assert.equal(await frame.locator('#pause-snow').getAttribute('aria-pressed'), 'true');
    await frame.locator('#pause-snow').click();
    await frame.locator('#stage[data-particle="recorded"]').waitFor({ timeout: 6000 });

    await jump('vent');
    const mix = frame.locator('[data-vent-step="2"]');
    await mix.click();
    assert.equal(await mix.getAttribute('aria-pressed'), 'true');
    await frame.locator('#open-vent').click();
    await frame.getByText('过程示意 → NOAA 档案', { exact: true }).waitFor();
    await frame.locator('#vent-record').waitFor({ state: 'visible' });
    const plume = frame.locator('#plume-target');
    await plume.click();
    assert.equal(await frame.locator('#mark-plume').getAttribute('aria-pressed'), 'true');
    assert.match(await frame.locator('#vent-record').innerText(), /339°C/);
    assert.equal(await frame.locator('#log-count').innerText(), '3');
    await page.screenshot({ path: path.join(evidence, `${label}-vent-transition.png`) });
    await frame.getByText('NOAA 档案 · 黑烟囱 · 约 3290 m', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(evidence, `${label}-vent.png`) });

    await jump('evidence');
    const notes = await frame.locator('#log-entries').innerText();
    assert.match(notes, /光线/);
    assert.match(notes, /沉降/);
    assert.match(notes, /羽流/);
    await frame.locator('input[name="evidence"][value="sample"]').check();
    const response = await frame.locator('#evidence-readout').innerText();
    assert.match(response, /样/);
    await frame.locator('[data-evidence-archive="jelly"]').click();
    assert.match(await sound.innerText(), /暂停/);
    const video = frame.locator('#jelly-video');
    await video.waitFor({ state: 'visible' });
    await video.evaluate(element => element.play());
    await frame.waitForFunction(() => document.querySelector('#jelly-video').currentTime > 0.1);
    const archive = await video.evaluate(element => {
      element.pause();
      return { width: element.videoWidth, duration: element.duration, time: element.currentTime, muted: element.muted };
    });
    assert(archive.width > 0 && archive.muted);
    await jump('snow');
    assert.match(await sound.innerText(), /开/);
    await sound.click();
    await frame.locator('#sound-toggle[aria-pressed="false"]').waitFor();
    assert.equal(await frame.locator('#stage').getAttribute('data-particle'), 'recorded');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 390, height: 844 });
    await frame.waitForFunction(() => innerWidth === 390);
    await jump('evidence');
    const badge = await frame.locator('.viewport-label').boundingBox();
    const clip = await video.boundingBox();
    assert(badge && clip && badge.y + badge.height <= clip.y + 1, 'A mobile archive label stays above the NOAA media.');
    await page.screenshot({ path: path.join(evidence, `${label}-mobile-archive.png`) });
    await jump('surface');
    const mobile = await measure(frame);
    assert(mobile.pageWidth <= mobile.width + 1);
    await page.screenshot({ path: path.join(evidence, `${label}-mobile.png`) });
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    results.formats[label] = { desktop, mobile, notes, response, archive, errors, external };
  } finally {
    await context.close();
  }
}

try {
  await checkPlayback('standalone', receipt.artifacts.standalone.path);
  await checkPlayback('workbench', receipt.artifacts.workbenchOffline.path);
  const workspace = path.join(evidence, 'cold-workspace');
  const filename = path.basename(receipt.artifacts.glx.path);
  await mkdir(workspace);
  await copyFile(receipt.artifacts.glx.path, path.join(workspace, filename));
  await withOfficialHost({ workspace, evidence: path.join(evidence, 'cold-host'), port: 45486 }, async call => {
    await call('tools.load', { names: ['project.read', 'view.observe'] });
    const opened = (await call('file.open', { path: filename })).data;
    const source = (await call('project.read', { path: 'entry.html', query: 'dive-depth' })).data;
    assert(source.matches?.length || source.content?.includes('dive-depth'));
    const observed = await call('view.observe', { target: opened.target, viewport: { width: 1440, height: 900 } }, 'cold-glx-entry');
    const { quickFacts, errors, structure } = observed.data;
    assert.equal(quickFacts.render, 'captured');
    assert.deepEqual(errors, []);
    assert(structure.some(line => line.includes('阳光照不到的地方')));
    results.coldGlx = { documentId: opened.documentId, render: quickFacts.render, errors, structure: structure.slice(0, 14) };
  });
  results.status = 'passed';
} catch (error) {
  results.status = 'failed';
  results.error = String(error);
  throw error;
} finally {
  await browser.close();
  await writeFile(path.join(evidence, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  console.log('Acceptance evidence:', evidence);
}
