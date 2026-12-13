import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { unzipSync } from 'fflate';
import { chromium } from 'playwright';
import sharp from 'sharp';

const { values } = parseArgs({
  options: { manifest: { type: 'string' }, out: { type: 'string' }, html: { type: 'string' }, zip: { type: 'string' },
    chromium: { type: 'string' }, only: { type: 'string' }, focus: { type: 'string' } },
});
assert(values.manifest, 'Supply --manifest <full remake manifest.json>');
assert(!values.only || ['single', 'http', 'file'].includes(values.only), '--only takes single, http, or file');
assert(!values.focus || ['video', 'route', 'resize'].includes(values.focus), '--focus takes video, route, or resize');
const manifestPath = path.resolve(values.manifest);
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const work = path.dirname(manifestPath);
const htmlFile = path.resolve(values.html ?? manifest.artifacts?.offline?.path ?? path.join(work, 'delivery', '深蓝之下-Runtime-first.html'));
const zipFile = path.resolve(values.zip ?? manifest.artifacts?.web?.path ?? path.join(work, 'delivery', '深蓝之下-Runtime-first-网页包.zip'));
const outputRoot = path.resolve(values.out ?? 'output/runtime-first-blue-descent-20261120/playback');
await mkdir(outputRoot, { recursive: true });
const evidence = await mkdtemp(path.join(outputRoot, 'run-'));
const pages = manifest.pages.map(page => ({ ...page, id: page.surfaceId ?? page.id }));
assert.equal(pages.length, 20, 'Use the full 20-act remake');
assert.equal(new Set(pages.map(page => page.id)).size, 20, 'Every act needs a unique formal scene identity');
assert(pages.every(page => page.id), 'Manifest has missing scene identities');
const [singleHtml, zip] = await Promise.all([readFile(htmlFile), readFile(zipFile)]);
const packageEntries = unzipSync(zip);
assert(packageEntries['index.html'], 'Missing ZIP index.html');

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.css': 'text/css', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};
const requests = [];
const server = createServer((request, response) => {
  const name = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname).slice(1) || 'index.html';
  if (name === 'favicon.ico') { response.writeHead(204).end(); return; }
  const bytes = packageEntries[name];
  if (!bytes) { response.writeHead(404).end(); return; }
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(bytes.length - 1, Number(range[2])) : bytes.length - 1;
  if (range && (start > end || start >= bytes.length)) {
    response.writeHead(416, { 'Content-Range': `bytes */${bytes.length}` }).end();
    return;
  }
  const body = bytes.subarray(start, end + 1);
  const headers = { 'Content-Type': mime[path.extname(name)] ?? 'application/octet-stream', 'Content-Length': body.length,
    'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=600' };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${bytes.length}`;
  requests.push({ name, bytes: request.method === 'HEAD' ? 0 : body.length, range: request.headers.range ?? null });
  response.writeHead(range ? 206 : 200, headers).end(request.method === 'HEAD' ? undefined : body);
});
const browserPath = values.chromium ?? await access(chromium.executablePath()).then(() => chromium.executablePath(), () => {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) throw new Error('Chromium is unavailable. Supply --chromium <browser path>');
  return path.join(process.env.LOCALAPPDATA, 'ms-playwright', 'chromium-1234', 'chrome-win64', 'chrome.exe');
});
const browser = await chromium.launch({ headless: true, executablePath: browserPath });
const viewport = { width: 1600, height: 900 };
function scriptFacts(bytes) {
  const scripts = [...Buffer.from(bytes).toString('utf8').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  const runtime = scripts.filter(([, attributes]) => !/\b(?:src|type)\s*=/.test(attributes)).sort((a, b) => b[2].length - a[2].length)[0]?.[2] ?? '';
  const course = scripts.find(([, attributes]) => /\bid=["']course-data["']/.test(attributes))?.[2] ?? '';
  return { runtime, bytes: { runtimeCode: Buffer.byteLength(runtime), courseData: Buffer.byteLength(course) } };
}
const singleScripts = scriptFacts(singleHtml);
const packageScripts = scriptFacts(packageEntries['index.html']);
const report = {
  manifest: manifestPath,
  inputs: { html: htmlFile, zip: zipFile },
  bytes: {
    singleHtml: singleHtml.length, zip: zip.length, packageEntry: packageEntries['index.html'].length,
    singleScripts: singleScripts.bytes, packageScripts: packageScripts.bytes,
    sameRuntimeCode: Boolean(singleScripts.runtime && singleScripts.runtime === packageScripts.runtime),
    packageAssets: Object.entries(packageEntries).filter(([name]) => name.startsWith('assets/')).reduce((sum, [, bytes]) => sum + bytes.length, 0),
    packageOfflineCarrier: packageEntries['course-assets.js']?.length ?? null,
  },
  method: { chromium: browser.version(), viewport, deviceScaleFactor: 1, profile: 'new browser context per format',
    firstHttpScreen: 'response body bytes through first visible stage and hit-testable authored next control',
    video: 'actual native controls via trusted mouse clicks, getVideoPlaybackQuality counters over startup and stable intervals' },
  formats: [],
};

const saveReport = () => writeFile(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2));
const action = name => `[data-blue-action="${name}"]`;
const stageSelector = '[data-blue-world]';
const readStage = frame => frame.evaluate(() => window.__blueStage.read());

function visibleBox(box, size) {
  return box && box.width > 0 && box.height > 0 && box.x < size.width && box.y < size.height;
}

async function visibleLocator(page, selector) {
  const size = page.viewportSize();
  for (const frame of page.frames()) {
    const matches = frame.locator(selector);
    for (const candidate of await matches.all()) {
      if (await candidate.isVisible().catch(() => false) && visibleBox(await candidate.boundingBox().catch(() => null), size)) return candidate;
    }
  }
}

async function findVisible(page, selector) {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    const found = await visibleLocator(page, selector);
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Visible authored element missing: ${selector}`);
}

async function getStage(page) {
  const canvas = await findVisible(page, stageSelector);
  const frame = await (await canvas.elementHandle()).ownerFrame();
  assert(frame);
  await frame.waitForFunction(() => typeof window.__blueStage?.read === 'function' && window.__blueStage.read().drawCount > 0);
  return { canvas, frame };
}

async function readyForScene(page, index, currentStage, checkControl = true) {
  const id = pages[index - 1].id;
  await page.waitForFunction(sceneId => window.coursePlayer?.navigation.readLocation() === sceneId, id, { timeout: 6000 });
  await page.waitForFunction(() => ![...document.head.querySelectorAll('style')].some(style => style.textContent.includes('::view-transition-group(guoling-navigation-'))
    && document.getAnimations({ subtree: true }).every(animation => animation.playState !== 'running' || animation.effect?.getComputedTiming().iterations === Infinity),
  undefined, { timeout: 6000 });
  if (checkControl) await (await findVisible(page, action('next'))).click({ trial: true });
  if (currentStage) {
    await currentStage.frame.waitForFunction(expected => Number(window.__blueStage?.read().scene) === expected, index, { timeout: 6000 });
    const after = await getStage(page);
    assert.equal(after.frame, currentStage.frame, 'Formal navigation remounted the persistent world');
  }
  return id;
}

async function clickScene(page, selector, index, currentStage) {
  try {
    const target = await findVisible(page, selector);
    await target.click();
    return await readyForScene(page, index, currentStage);
  } catch (error) {
    const id = await page.evaluate(() => window.coursePlayer.navigation.readLocation());
    const nativeIndex = pages.findIndex(scene => scene.id === id) + 1;
    const canvas = currentStage && await readStage(currentStage.frame).then(facts => facts.scene, () => null);
    throw new Error(`${selector} expected act ${index}, formal act ${nativeIndex}, painted act ${canvas}. ${error}`);
  }
}

async function sceneGeometry(page) {
  return page.evaluate(() => {
    const visible = node => node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const text = [...document.querySelectorAll('[data-text-component-content]')].filter(visible).map(node => {
      const box = node.getBoundingClientRect();
      const out = box.x < -2 || box.y < -2 || box.right > innerWidth + 2 || box.bottom > innerHeight + 2;
      return { text: node.textContent.trim().slice(0, 120), overflow: out || node.closest('[data-text-component]')?.dataset.textOverflow === 'true' };
    });
    const brokenImages = [...document.querySelectorAll('img')].filter(node => visible(node) && node.complete && !node.naturalWidth).map(node => node.alt);
    return { nativeTextCount: text.length, overflow: text.filter(node => node.overflow), brokenImages };
  });
}

async function fontFacts(frame) {
  const fonts = await frame.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].filter(font => font.family.replace(/["']/g, '') === 'Blue Descent Sans')
      .map(font => ({ family: font.family, status: font.status, weight: font.weight }));
  });
  assert(fonts.some(font => font.status === 'loaded'), 'The packaged typeface did not load in the isolated content realm');
  return fonts;
}

async function pressure(scene) {
  const seaLevel = await findVisible(scene, '[data-depth="0"]');
  const frame = await (await seaLevel.elementHandle()).ownerFrame();
  const readings = [];
  for (const [depth, expected] of [[0, '0.10'], [1000, '10.2'], [4000, '40.3']]) {
    await frame.locator(`[data-depth="${depth}"]`).click();
    const measured = await frame.locator('#mpa').textContent();
    assert.equal(measured, expected);
    readings.push({ depth, mpa: measured });
  }
  return { readings, fonts: await fontFacts(frame) };
}

async function dragLight(page, currentStage) {
  const target = await findVisible(page, action('light-hotspot'));
  const input = await findVisible(page, action('red-slider'));
  const box = await target.boundingBox();
  const before = await readStage(currentStage.frame);
  const point = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  await page.mouse.move(...point(.22, .25));
  await page.mouse.down();
  await page.mouse.move(...point(.76, .49), { steps: 8 });
  await page.mouse.up();
  await currentStage.frame.waitForFunction(() => window.__blueStage.read().light.x > .65);
  await input.press('End');
  await currentStage.frame.waitForFunction(() => window.__blueStage.read().light.red === 1);
  const after = await readStage(currentStage.frame);
  assert(after.drawCount > before.drawCount);
  return { before, after };
}

async function trackSnow(page, currentStage, keepSelected = false) {
  const target = await findVisible(page, action('snow-target'));
  await target.click({ position: { x: 245, y: 210 } });
  await currentStage.frame.waitForFunction(() => window.__blueStage.read().snow.selectedId != null);
  const selected = await readStage(currentStage.frame);
  const toggle = await findVisible(page, action('snow-toggle'));
  await toggle.click();
  await currentStage.frame.waitForFunction(() => window.__blueStage.read().snow.paused === true);
  const paused = (await readStage(currentStage.frame)).snow;
  await page.waitForTimeout(150);
  assert.equal((await readStage(currentStage.frame)).snow.selectedPhase, paused.selectedPhase);
  await toggle.click();
  await currentStage.frame.waitForFunction(phase => {
    const { snow } = window.__blueStage.read();
    return !snow.paused && snow.selectedPhase !== phase;
  }, paused.selectedPhase);
  await (await findVisible(page, action('snow-reset'))).click();
  await currentStage.frame.waitForFunction(() => window.__blueStage.read().snow.selectedId == null);
  const reset = await readStage(currentStage.frame);
  if (!keepSelected) return { selected, paused, reset };
  await target.click({ position: { x: 245, y: 210 } });
  await currentStage.frame.waitForFunction(() => window.__blueStage.read().snow.selectedId != null);
  return { selected, paused, reset, follow: (await readStage(currentStage.frame)).snow };
}

async function counterlight(page, currentStage) {
  const bodyLight = await findVisible(page, action('belly-slider'));
  const before = await readStage(currentStage.frame);
  await bodyLight.press('End');
  await currentStage.frame.waitForFunction(() => window.__blueStage.read().light.belly === 1);
  const after = await readStage(currentStage.frame);
  assert.equal(after.light.red, before.light.red, 'Changing belly light changed red-light state');
  assert(after.drawCount > before.drawCount, 'The world did not draw the new belly-light state');
  assert.match(await bodyLight.locator('xpath=../following-sibling::output').textContent(), /比上方微光亮/);
  return { before, after };
}

async function nativeVideo(page, currentStage, complete = true) {
  const video = await findVisible(page, 'video');
  const videoHandle = await video.elementHandle();
  const frame = await videoHandle.ownerFrame();
  assert.equal(frame, page.mainFrame(), 'Video must remain a native scene object');
  const read = () => videoHandle.evaluate(element => ({
    readyState: element.readyState, duration: element.duration, currentTime: element.currentTime, paused: element.paused, ended: element.ended,
    width: element.videoWidth, height: element.videoHeight, controls: element.controls,
    total: element.getVideoPlaybackQuality().totalVideoFrames, dropped: element.getVideoPlaybackQuality().droppedVideoFrames,
  }));
  const wait = async predicate => {
    try {
      await frame.waitForFunction(({ element, operation }) => {
        if (operation === 'paused') return element.paused;
        if (operation === 'metadata') return element.readyState >= 1;
        if (operation === 'ended') return element.ended;
        if (operation === 'replay') return !element.paused && element.currentTime < 1;
        return !element.paused && element.currentTime >= Number(operation);
      }, { element: videoHandle, operation: predicate }, { timeout: predicate === 'ended' ? 16000 : 8000 });
    } catch (error) {
      throw new Error(`Video ${predicate}: ${JSON.stringify(await read())}. ${error}`);
    }
    return read();
  };
  async function control() {
    const box = await videoHandle.boundingBox();
    assert(box, 'Native player controls are not visible');
    await page.mouse.move(box.x + 25, box.y + box.height - 48);
    await page.mouse.click(box.x + 25, box.y + box.height - 48);
  }
  const initial = await wait('metadata');
  assert(initial.paused && initial.controls, 'The archive starts with manual native playback');
  assert(initial.width > 0 && initial.height > 0 && initial.duration > 2, 'Archive decoder did not expose a playable video');
  await control();
  const startup = await wait(.6);
  const stable = await wait(1.7);
  assert(stable.total > startup.total, 'Stable sample did not contain newly presented video frames');
  await control();
  const paused = await wait('paused');
  await page.waitForTimeout(140);
  assert(Math.abs((await read()).currentTime - paused.currentTime) < .08, 'Paused archive continued playing');
  const measures = { initial, startup, stable, paused, startupDropped: startup.dropped - initial.dropped,
    stableDropped: stable.dropped - startup.dropped, startupFrames: startup.total - initial.total, stableFrames: stable.total - startup.total };
  if (!complete) return measures;
  await control();
  await wait(paused.currentTime + .15);
  await clickScene(page, action('next'), 13, currentStage);
  const atLeave = await wait('paused');
  await clickScene(page, action('previous'), 12, currentStage);
  const onReturn = await read();
  assert(onReturn.paused, 'Returning to the archive unexpectedly triggered autoplay');
  await control();
  const resumed = await wait(onReturn.currentTime + .15);
  const ended = await wait('ended');
  await control();
  const replay = await wait('replay');
  await control();
  await wait('paused');
  return { ...measures, atLeave, onReturn, resumed, ended, replay };
}

async function smallViewport(page, currentStage) {
  const next = await findVisible(page, action('next'));
  const frame = await (await next.elementHandle()).ownerFrame();
  const before = await next.boundingBox();
  await page.setViewportSize({ width: 1280, height: 720 });
  try {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    const playwrightBox = await next.boundingBox();
    const local = await next.evaluate(element => {
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height, viewportWidth: innerWidth, viewportHeight: innerHeight };
    });
    const owner = await frame.frameElement();
    const iframe = await owner.boundingBox();
    assert(iframe && local.viewportWidth && local.viewportHeight);
    // Playwright's nested locator rect does not include the work's frame scale.
    // Map the inner control center through the projected iframe's real box.
    const center = { x: iframe.x + (local.x + local.width / 2) * iframe.width / local.viewportWidth,
      y: iframe.y + (local.y + local.height / 2) * iframe.height / local.viewportHeight };
    const innerHit = await next.evaluate(element => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    });
    const hit = await owner.evaluate((element, point) => {
      const picked = element.ownerDocument.elementFromPoint(point.x, point.y);
      return { matched: picked === element, tag: picked?.tagName, innerWidth, innerHeight };
    }, center);
    const geometry = await sceneGeometry(page);
    const evidenceData = { before, playwrightBox, local, iframe, center, hit, innerHit, geometry };
    await writeFile(path.join(evidence, '14-desktop-1280.json'), JSON.stringify(evidenceData, null, 2));
    await page.screenshot({ path: path.join(evidence, '14-desktop-1280.jpg'), type: 'jpeg', quality: 82 });
    assert(hit.matched && innerHit && center.x < 1280 && center.y < 720, 'Authored next does not receive pointer input after resize');
    assert(geometry.nativeTextCount > 0 && !geometry.overflow.length);
    await page.mouse.click(center.x, center.y);
    await readyForScene(page, 15, currentStage, false);
    return evidenceData;
  } finally {
    await page.setViewportSize(viewport);
    const location = await page.evaluate(() => window.coursePlayer.navigation.readLocation());
    if (location === pages[14].id) await clickScene(page, action('previous'), 14, currentStage);
  }
}

async function archivePhoto(page, currentStage) {
  const scene = page.locator(`[data-compiled-surface="${pages[13].id}"]`);
  const image = scene.locator('img').first();
  await image.waitFor({ state: 'visible' });
  const imageHandle = await image.elementHandle();
  await page.waitForFunction(element => element.complete && element.naturalWidth > 0, imageHandle);
  const text = await scene.innerText();
  assert.match(text, /339\s*°\s*C/);
  assert.match(text, /3290/);
  const stage = await readStage(currentStage.frame);
  assert(stage.quiet, 'Documentary photo did not settle the background into archive mode');
  return { photo: await image.evaluate(element => ({ width: element.naturalWidth, height: element.naturalHeight })),
    stage };
}

async function verifyStates(page) {
  const candidates = pages[17].objects?.filter(object => object.source?.to?.startsWith('#')) ?? [];
  if (!candidates.length) throw new Error('Manifest has no authored scene 18 feedback controls');
  const observed = [];
  for (const object of candidates) {
    const key = object.source.to.slice(1);
    const expected = pages[17].states?.[key]?.stateId;
    assert(expected, `Missing formal state identity for ${key}`);
    await page.locator(`[data-compiled-node="${object.instanceId}"]`).click();
    await page.waitForFunction(id => window.coursePlayer.navigation.currentStateId() === id, expected);
    observed.push({ key, stateId: expected });
  }
  return observed;
}

async function verifySources(page) {
  const firstGroup = await findVisible(page, '[data-open]');
  const frame = await (await firstGroup.elementHandle()).ownerFrame();
  const groups = await frame.locator('[data-open]').count();
  const links = await frame.locator('.links a').evaluateAll(anchors => anchors.map(anchor => anchor.href));
  const fonts = await fontFacts(frame);
  await firstGroup.click();
  assert(await visibleLocator(page, '.links a'), 'Opening a source group did not expose its citations');
  assert(groups >= 5 && new Set(links).size >= 29, 'Reference groups or attributed scientific sources are missing');
  return { groups, sources: new Set(links).size, fonts };
}

async function contactSheet(shots) {
  const thumbnails = await Promise.all(shots.map(async (file, i) => ({
    input: await sharp(file).resize(320, 180).toBuffer(), left: i % 4 * 320, top: Math.floor(i / 4) * 180,
  })));
  if (thumbnails.length) await sharp({ create: { width: 1280, height: Math.ceil(thumbnails.length / 4) * 180, channels: 3, background: '#06121a' } })
    .composite(thumbnails).jpeg({ quality: 88 }).toFile(path.join(evidence, 'contact-sheet.jpg'));
}

async function format(kind, url, { full = false, offline = false, reducedMotion = 'no-preference' } = {}) {
  const result = { kind, url, checks: [], consoleErrors: [], pageErrors: [], failedRequests: [], cancelledRequests: [], geometry: [] };
  report.formats.push(result);
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, offline, reducedMotion });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('console', message => { if (message.type() === 'error') result.consoleErrors.push(message.text().slice(0, 500)); });
  page.on('pageerror', error => result.pageErrors.push(error.message));
  page.on('requestfailed', request => {
    const fact = { url: request.url().slice(0, 180), error: request.failure()?.errorText, resourceType: request.resourceType() };
    const mediaEnded = fact.error === 'net::ERR_ABORTED' && (fact.resourceType === 'media' || fact.url.startsWith('blob:'));
    (mediaEnded ? result.cancelledRequests : result.failedRequests).push(fact);
  });
  const firstRequest = requests.length;
  const runCheck = async (name, work) => {
    try { result.checks.push({ name, passed: true, evidence: await work() }); }
    catch (error) {
      result.checks.push({ name, passed: false, error: String(error) });
      console.error(kind, name, String(error));
    }
  };
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => Boolean(window.coursePlayerReady), {}, { timeout: 20000 });
    result.playerReadyMs = await page.evaluate(async () => { await window.coursePlayerReady; return performance.now(); });
    const currentStage = await getStage(page);
    await readyForScene(page, 1, currentStage);
    result.visibleOperableMs = await page.evaluate(() => performance.now());
    result.firstScreen = requests.slice(firstRequest);
    result.firstScreenBodyBytes = result.firstScreen.reduce((sum, request) => sum + request.bytes, 0);
    if (kind === 'package-http') assert(!result.firstScreen.some(request => request.name === 'course-assets.js'), 'HTTP loaded the offline Base64 compatibility script');
    if (full && !values.focus) {
      const shots = [];
      await runCheck('all-20-acts-authored-next', async () => {
        const visited = [];
        let selectedSnowId;
        for (let index = 1; index <= pages.length; index += 1) {
          if (index > 1) await clickScene(page, action('next'), index, currentStage);
          const facts = await sceneGeometry(page);
          const shot = path.join(evidence, `act-${String(index).padStart(2, '0')}.jpg`);
          await page.screenshot({ path: shot, type: 'jpeg', quality: 76 });
          shots.push(shot);
          result.geometry.push({ index, key: pages[index - 1].key, ...facts });
          visited.push(await readStage(currentStage.frame));
          if (index === 5) await runCheck('05-trusted-light-drag-and-red-light', () => dragLight(page, currentStage));
          if (index === 6) await runCheck('06-counterillumination', () => counterlight(page, currentStage));
          if (index === 8) await runCheck('08-local-pressure-model-and-shared-font', () => pressure(page));
          if (index === 10) await runCheck('10-select-pause-resume-reset-snow', async () => {
            const facts = await trackSnow(page, currentStage, true);
            selectedSnowId = facts.follow.selectedId;
            return facts;
          });
          if (index === 11 && selectedSnowId != null) await runCheck('11-same-particle-across-scene', async () => {
            const { snow } = await readStage(currentStage.frame);
            assert.equal(snow.selectedId, selectedSnowId);
            assert(['eaten', 'broken-down', 'sinking'].includes(snow.selectedFate), 'Selected particle did not acquire a visible path');
            return snow;
          });
          if (index === 12) {
            await runCheck('12-native-video-controls-and-frame-quality', () => nativeVideo(page, currentStage));
            if (await page.evaluate(() => window.coursePlayer.navigation.readLocation()) === pages[12].id)
              await clickScene(page, action('previous'), 12, currentStage);
          }
          if (index === 14) {
            await runCheck('14-original-archive-photograph', () => archivePhoto(page, currentStage));
            await runCheck('14-small-desktop-projection', () => smallViewport(page, currentStage));
          }
          if (index === 17 && selectedSnowId != null) await runCheck('17-particle-path-reconnects', async () => {
            const { snow } = await readStage(currentStage.frame);
            assert.equal(snow.selectedId, selectedSnowId);
            assert(['eaten', 'broken-down', 'sinking'].includes(snow.selectedFate));
            return snow;
          });
          if (index === 18) await runCheck('18-authored-native-feedback', () => verifyStates(page));
          if (index === 20) await runCheck('20-real-source-and-media-index', () => verifySources(page));
        }
        assert.equal(visited.length, pages.length);
        assert(visited.every((facts, index) => index === 0 || facts.drawCount >= visited[index - 1].drawCount), 'World draw count reset at a scene change');
        assert(result.geometry.every(scene => scene.nativeTextCount > 0), 'Scenes with no visible native text');
        assert(result.geometry.every(scene => scene.overflow.length === 0 && scene.brokenImages.length === 0), 'Clipped native text or broken images in scene geometry');
        await clickScene(page, action('next'), 1, currentStage);
        return visited;
      });
      await contactSheet(shots);
    }
    if (values.focus === 'resize') {
      await runCheck('14-small-desktop-projection', async () => {
        await page.evaluate(async id => { await window.coursePlayer.go(id); }, pages[13].id);
        await readyForScene(page, 14, currentStage);
        return smallViewport(page, currentStage);
      });
    } else if (values.focus === 'video') {
      await runCheck('12-native-video-focused', async () => {
        for (let index = 2; index <= 12; index++) await clickScene(page, action('next'), index, currentStage);
        return nativeVideo(page, currentStage, full);
      });
    } else if (kind === 'package-file-offline') {
      await runCheck('direct-file-author-next', async () => ({
        scene: await clickScene(page, action('next'), 2, currentStage), stage: await readStage(currentStage.frame),
      }));
    } else {
      await runCheck('authored-chapter-route-and-revisit', async () => {
        await clickScene(page, action('route'), 2, currentStage);
        await clickScene(page, '[data-scene="9"]', 10, currentStage);
        if (kind === 'package-http') await trackSnow(page, currentStage);
        await clickScene(page, action('previous'), 9, currentStage);
        await clickScene(page, action('next'), 10, currentStage);
        return { sceneId: pages[9].id, stage: await readStage(currentStage.frame) };
      });
      if (kind === 'package-http' && !values.focus) await runCheck('native-video-http', async () => {
        await clickScene(page, action('next'), 11, currentStage);
        await clickScene(page, action('next'), 12, currentStage);
        return nativeVideo(page, currentStage, false);
      });
    }
    if (kind === 'package-http') {
      result.allRequests = requests.slice(firstRequest);
      assert(!result.allRequests.some(request => request.name === 'course-assets.js'), 'HTTP used the offline Base64 compatibility script');
    }
  } catch (error) {
    result.checks.push({ name: 'startup', passed: false, error: String(error) });
    console.error(kind, String(error));
  } finally {
    await context.close();
    await saveReport();
  }
  result.passed = result.checks.every(check => check.passed) && !result.pageErrors.length && !result.failedRequests.length && !result.consoleErrors.length;
  await saveReport();
  console.log(kind, result.passed ? 'PASS' : 'FAIL', JSON.stringify(result.checks.map(({ name, passed }) => ({ name, passed }))));
}

try {
  if (!values.only || values.only === 'single') await format('single-html-offline', pathToFileURL(htmlFile).href, { full: true, offline: true });
  if (!values.only || values.only === 'http') {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await format('package-http', `http://127.0.0.1:${server.address().port}/index.html`);
  }
  if (!values.only || values.only === 'file') {
    const packageFolder = path.join(evidence, 'package-file');
    for (const [name, bytes] of Object.entries(packageEntries)) {
      if (name.endsWith('/')) continue;
      const file = path.resolve(packageFolder, name);
      assert(file.startsWith(packageFolder + path.sep), `Invalid package entry ${name}`);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, bytes, { flag: 'wx' });
    }
    await format('package-file-offline', pathToFileURL(path.join(packageFolder, 'index.html')).href, { offline: true, reducedMotion: 'reduce' });
  }
} finally {
  if (server.listening) await new Promise(resolve => server.close(resolve));
  await browser.close();
  report.completedAt = new Date().toISOString();
  await saveReport();
}
console.log(path.join(evidence, 'report.json'));
if (report.formats.some(format => !format.passed)) process.exitCode = 1;
