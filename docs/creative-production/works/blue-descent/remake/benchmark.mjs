import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { scenes } from './scenes.mjs';

const [guolingHtml, directHtml, destination, ...options] = process.argv.slice(2);
assert(guolingHtml && directHtml && destination, 'Usage: node benchmark.mjs <guoling-samples.html> <direct-samples.html> <report-dir> [--headless] [--one-pair]');
assert(options.every(option => option === '--headless' || option === '--one-pair'), 'Unknown benchmark option');
const pairCount = options.includes('--one-pair') ? 1 : 3;
const viewport = { width: 1600, height: 900 };
const output = path.resolve(destination);
const inputs = { guoling: path.resolve(guolingHtml), direct: path.resolve(directHtml) };
assert(inputs.guoling !== inputs.direct, 'Use separate Guoling and directly authored HTML artifacts');
const matchedAssets = JSON.parse(await readFile(inputs.direct + '.assets.json', 'utf8'));
assert.equal(path.resolve(matchedAssets.guolingOfflineArtifact), inputs.guoling,
  'Generate the direct artifact from the manifest of the Guoling offline artifact under test');
const artifactSha256 = createHash('sha256').update(await readFile(inputs.guoling)).digest('hex');
assert.equal(matchedAssets.guolingOfflineSha256, artifactSha256, 'The matched Guoling sample changed after building the direct artifact');

const expectedScenes = { 5: 'colour', 10: 'snow', 14: 'vents' };
const sampleText = Object.fromEntries(Object.entries(expectedScenes).map(([number, key]) => {
  const scene = scenes.find(item => item.key === key);
  assert(scene, 'Missing scene ' + key);
  const title = scene.objects.find(item => item.type === 'text' && item.appearance.fontSize >= 48);
  assert(title, 'Missing native title in ' + key);
  return [number, title.text.split('\n')[0].trim()];
}));

const markPrefix = 'blue-bench:';

function installProbe({ courseProtocol }) {
  const clock = () => performance.timeOrigin + performance.now();
  const marks = {};
  const draws = [];
  const longTasks = [];
  const operations = [];
  let clearInput, expected, lastDraw;

  function mark(name, at = clock()) {
    marks[name] ??= at;
    if (marks[name] === at) performance.mark('blue-bench:' + name, { startTime: Math.max(0, at - performance.timeOrigin) });
  }

  function matches(facts, rule) {
    for (const [key, value] of Object.entries(rule)) {
      const observed = key.split('.').reduce((result, field) => result?.[field], facts);
      if (Array.isArray(value) && !(observed >= value[0] && observed <= value[1])) return false;
      if (value && typeof value === 'object' && 'present' in value && observed == null) return false;
      if ((value === null || typeof value !== 'object') && observed !== value) return false;
    }
    return true;
  }

  window.__blueBenchmarkDraw = facts => {
    const at = clock();
    draws.push({ at, scene: facts.scene, count: facts.drawCount });
    lastDraw = facts;
    mark('first-painter', at);
    if (expected && matches(facts, expected.rule)) {
      mark(expected.name + ':paint', at);
      expected = undefined;
    }
  };

  // Author documents may be parsed with document.open(), which discards
  // early listeners. Arm the trusted event on the current document.
  function armInput(name, selector, type) {
    clearInput?.();
    const listener = event => {
      if (!event.isTrusted || event.target.closest?.('[data-blue-action]')?.dataset.blueAction !== selector) return;
      mark(name + ':input', performance.timeOrigin + event.timeStamp);
      clearInput();
    };
    document.addEventListener(type, listener, true);
    clearInput = () => document.removeEventListener(type, listener, true);
  }

  try {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) longTasks.push({ at: performance.timeOrigin + entry.startTime, duration: entry.duration, attribution: entry.name });
    }).observe({ type: 'longtask', buffered: true });
  } catch { /* Report an unavailable observer as no observer, not as a measured zero. */ }

  window.__blueBench = {
    armInput,
    armPaint: (name, rule) => { expected = { name, rule }; },
    mark, marks, draws, longTasks, operations,
    supportsLongTasks: typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes.includes('longtask'),
    get lastDraw() { return lastDraw; },
  };
  if (window.top !== window) return;
  mark('cold:start', performance.timeOrigin);
  if (!courseProtocol) return;

  // Diagnostic anchors in the published host. They do not stand in for a
  // visibly painted stage or a control reachable by trusted input.
  let playerReady;
  Object.defineProperty(window, 'coursePlayerReady', {
    configurable: true,
    get: () => playerReady,
    set(value) {
      playerReady = value;
      void Promise.resolve(value).then(() => mark('player:ready'), () => {});
    },
  });
  const ports = new WeakMap();
  const operationTypes = new Set(['initialize-document', 'document', 'mount']);
  const post = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function (message, ...rest) {
    if (operationTypes.has(message?.type)) {
      let pending = ports.get(this);
      if (!pending) {
        pending = new Map();
        ports.set(this, pending);
        this.addEventListener('message', event => {
          if (event.data?.type !== 'reply') return;
          const row = pending.get(event.data.id);
          if (!row) return;
          row.ackAt = clock();
          row.error = event.data.error == null ? null : String(event.data.error);
          pending.delete(event.data.id);
        });
      }
      const row = { type: message.type, sourceId: message.instance?.id, sentAt: clock() };
      pending.set(message.id, row);
      operations.push(row);
    }
    return post.call(this, message, ...rest);
  };
}

function round(value) { return value == null ? null : Math.round(value * 10) / 10; }
function elapsed(start, end) { return start == null || end == null ? null : round(end - start); }
function quantiles(values) {
  const ordered = values.filter(value => typeof value === 'number').sort((a, b) => a - b);
  if (!ordered.length) return { samples: 0, median: null, min: null, max: null, p95: null };
  const middle = (ordered[Math.floor((ordered.length - 1) / 2)] + ordered[Math.ceil((ordered.length - 1) / 2)]) / 2;
  return { samples: ordered.length, median: round(middle), min: round(ordered[0]), max: round(ordered.at(-1)), p95: round(ordered[Math.ceil(ordered.length * .95) - 1]) };
}

async function displayedFrames(page) {
  const frames = await Promise.all(page.frames().map(async frame => {
    if (!frame.parentFrame()) return frame;
    try {
      const host = await frame.frameElement();
      return await host.isVisible() ? frame : null;
    } catch { return null; }
  }));
  return frames.filter(Boolean);
}

async function locate(page, pick, description) {
  const deadline = Date.now() + 12_000;
  do {
    for (const frame of await displayedFrames(page)) {
      const locator = pick(frame).first();
      if (await locator.isVisible().catch(() => false)) return { frame, locator };
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  } while (Date.now() < deadline);
  throw Error('Visible ' + description + ' not found');
}

const actionLocator = (page, action) => locate(page,
  frame => frame.locator(`[data-blue-input-ready="true"] [data-blue-action="${action}"]`), action);
const stageLocator = page => locate(page, frame => frame.locator('canvas[data-blue-world]'), 'persistent water canvas');

async function waitForHit({ frame, locator }) {
  const point = (rect, value) => [rect.x + rect.width * value, rect.y + rect.height * value];
  const timeout = Date.now() + 12_000;
  do {
    const target = await locator.boundingBox();
    if (target) {
      const [x, y] = point(target, .5);
      let reachable = await locator.evaluate(node => {
        const rect = node.getBoundingClientRect();
        const top = node.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return node.contains(top);
      });
      for (let current = frame; reachable && current.parentFrame(); current = current.parentFrame()) {
        const host = await current.frameElement();
        const bounds = await host.boundingBox();
        reachable = Boolean(bounds) && await host.evaluate((iframe, geometry) => {
          const rect = iframe.getBoundingClientRect();
          const localX = rect.x + (geometry.x - geometry.bounds.x) * rect.width / geometry.bounds.width;
          const localY = rect.y + (geometry.y - geometry.bounds.y) * rect.height / geometry.bounds.height;
          return iframe.ownerDocument.elementFromPoint(localX, localY) === iframe;
        }, { x, y, bounds });
      }
      if (reachable) return;
    }
    await new Promise(resolve => setTimeout(resolve, 16));
  } while (Date.now() < timeout);
  throw Error('The visible control never became hit-testable from the top document');
}

async function sceneReady(page, scene) {
  const native = await locate(page, frame => frame.getByText(sampleText[scene]), 'scene ' + scene + ' heading');
  await native.locator.evaluate(async node => {
    await document.fonts.ready;
    const style = getComputedStyle(node);
    const box = node.getBoundingClientRect();
    if (style.visibility === 'hidden' || box.width <= 0 || box.height <= 0) throw Error('Scene heading has no visible area');
  });
  if (scene === 14) {
    const photo = await locate(page, frame => frame.locator('img'), 'vent archive photo');
    await photo.locator.evaluate(async image => {
      await image.decode();
      if (!image.naturalWidth) throw Error('Vent archive photo did not decode');
    });
  }
  const input = await actionLocator(page, scene === 5 ? 'light-hotspot' : scene === 10 ? 'snow-toggle' : 'next');
  // Require the actual browser hit path through host frames and overlays.
  await waitForHit(input);
  const { locator: next } = await actionLocator(page, 'next');
  const expected = matchedAssets.navigation.find(({ index }) => index === scene).nextLabel;
  assert.equal((await next.textContent()).trim(), expected, 'Both arms must use the same navigation label');
}

async function captureState(frame, name, expected) {
  await frame.waitForFunction(step => Boolean(window.__blueBench?.marks[step + ':paint']), name, { timeout: 12_000 });
  const result = await frame.evaluate(step => ({ facts: window.__blueBench.lastDraw, at: window.__blueBench.marks[step + ':paint'] }), name);
  for (const [key, value] of Object.entries(expected)) {
    const fact = key.split('.').reduce((record, part) => record?.[part], result.facts);
    if (Array.isArray(value)) assert(fact >= value[0] && fact <= value[1], `${name}: ${key} was ${fact}, expected ${value.join('–')}`);
    else if (value && typeof value === 'object' && 'present' in value) assert(fact != null, `${name}: ${key} was absent`);
    else assert.equal(fact, value, `${name}: ${key}`);
  }
  return result;
}

async function measure(page, stage, name, selector, event, drive, expected, readyScene) {
  const input = await actionLocator(page, selector);
  await waitForHit(input);
  await Promise.all([
    input.frame.evaluate(({ name, selector, event }) => window.__blueBench.armInput(name, selector, event), { name, selector, event }),
    stage.frame.evaluate(({ name, expected }) => window.__blueBench.armPaint(name, expected), { name, expected }),
  ]);
  await drive(input.locator);
  const { facts, at } = await captureState(stage.frame, name, expected);
  const inputAt = await input.frame.evaluate(step => window.__blueBench.marks[step + ':input'], name);
  assert(inputAt && at >= inputAt, name + ' needs a trusted input before the actual canvas update');
  if (readyScene) await sceneReady(page, readyScene);
  const readyAt = await page.evaluate(step => {
    window.__blueBench.mark(step + ':ready');
    return window.__blueBench.marks[step + ':ready'];
  }, name);
  return { name, inputAt, paintAt: at, readyAt, painterFeedbackMs: elapsed(inputAt, at), visibleOperableObservedMs: elapsed(inputAt, readyAt), facts };
}

async function readTrace(session) {
  const complete = new Promise(resolve => session.once('Tracing.tracingComplete', resolve));
  await session.send('Tracing.end');
  const { stream } = await complete;
  const buffers = [];
  let eof = false;
  while (!eof) {
    const chunk = await session.send('IO.read', { handle: stream });
    buffers.push(Buffer.from(chunk.data, chunk.base64Encoded ? 'base64' : 'utf8'));
    eof = chunk.eof;
  }
  await session.send('IO.close', { handle: stream });
  return Buffer.concat(buffers);
}

function processCompositorTrace(raw, run) {
  const events = JSON.parse(raw.toString()).traceEvents;
  const mark = name => events.find(item => item.name === markPrefix + name)?.ts;
  // Display::DrawAndSwap and DrawFrame are compositor evidence. Keep the
  // event name so the report never presents these as display-hardware telemetry.
  const draws = events.filter(item => ['DrawFrame', 'Display::DrawAndSwap'].includes(item.name) && typeof item.ts === 'number');
  const screenshots = events.filter(item => item.name === 'Screenshot' && typeof item.ts === 'number');
  const firstAfter = (ordered, time) => ordered.filter(item => time != null && item.ts >= time).sort((left, right) => left.ts - right.ts)[0];
  for (const item of [run.cold, ...run.actions]) {
    const start = mark(item.name + (item.name === 'cold' ? ':start' : ':input'));
    const paint = mark(item.name === 'cold' ? 'first-painter' : item.name + ':paint');
    const operable = mark(item.name + ':ready');
    const candidate = firstAfter(draws, item.name === 'cold' ? operable : paint);
    const filmstrip = firstAfter(screenshots, item.name === 'cold' ? operable : paint);
    item.compositor = {
      event: candidate?.name ?? null,
      firstFrameAfterPaintMs: candidate && start != null ? round((candidate.ts - start) / 1000) : null,
      firstFilmstripFrameAfterPaintMs: filmstrip && start != null ? round((filmstrip.ts - start) / 1000) : null,
    };
  }
  const stableStart = mark('stable:start'), stableEnd = mark('stable:end');
  const drawFrame = draws.some(item => item.name === 'DrawFrame') ? 'DrawFrame' : 'Display::DrawAndSwap';
  const frameTimes = draws.filter(item => item.name === drawFrame && item.ts >= stableStart && item.ts <= stableEnd)
    .map(item => item.ts / 1000).sort((left, right) => left - right);
  const intervals = frameTimes.slice(1).map((value, index) => value - frameTimes[index]);
  run.steady.compositor = { event: drawFrame, frames: frameTimes.length, intervalsMs: quantiles(intervals) };
  run.trace = { marks: events.filter(item => item.name?.startsWith(markPrefix)).length, compositorDrawEvents: draws.length, screenshots: screenshots.length };
}

async function sample(browser, arm, pair) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, offline: true, reducedMotion: 'no-preference' });
  await context.addInitScript(installProbe, { courseProtocol: arm === 'guoling' });
  const page = await context.newPage();
  const run = { arm, pair, errors: [], actions: [], checks: {} };
  page.on('pageerror', error => run.errors.push(String(error)));
  const session = await context.newCDPSession(page);
  await session.send('Tracing.start', {
    categories: 'blink.user_timing,devtools.timeline,disabled-by-default-devtools.timeline.frame,disabled-by-default-devtools.screenshot,benchmark',
    transferMode: 'ReturnAsStream',
  });
  try {
    await page.goto(pathToFileURL(inputs[arm]).href, { waitUntil: 'commit', timeout: 20_000 });
    const stage = await stageLocator(page);
    await stage.frame.waitForFunction(() => window.__blueBench?.lastDraw?.scene === 5, {}, { timeout: 15_000 });
    const stageIdentity = await stage.locator.elementHandle();
    await sceneReady(page, 5);
    const main = await page.evaluate(() => {
      window.__blueBench.mark('cold:ready');
      const navigation = performance.getEntriesByType('navigation')[0];
      return { start: window.__blueBench.marks['cold:start'], ready: window.__blueBench.marks['cold:ready'],
        playerReady: window.__blueBench.marks['player:ready'], domInteractive: navigation?.domInteractive,
        parserDomContentLoaded: navigation?.domContentLoadedEventEnd };
    });
    const firstDraw = await stage.frame.evaluate(() => window.__blueBench.marks['first-painter']);
    run.cold = { name: 'cold', ...main, firstPainterMs: elapsed(main.start, firstDraw), playerReadyMs: elapsed(main.start, main.playerReady),
      visibleOperableObservedMs: elapsed(main.start, main.ready) };

    const click = locator => locator.click({ timeout: 12_000 });
    const action = async (name, selector, event, driver, state, destinationScene) => {
      const result = await measure(page, stage, name, selector, event, driver, state, destinationScene);
      run.actions.push(result);
      return result;
    };
    const capture = name => page.screenshot({ path: path.join(output, `${pair}-${arm}-${name}.png`), timeout: 12_000 });
    if (pair === 1) await capture('05');

    await action('move-observation-light', 'light-hotspot', 'pointerdown', async locator => {
      const box = await locator.boundingBox();
      assert(box, 'Light observation surface has no bounds');
      await page.mouse.move(box.x + box.width * .3, box.y + box.height * .35);
      await page.mouse.down();
      await page.mouse.up();
    }, { scene: 5, 'light.x': [.26, .34], 'light.y': [.31, .39] });

    const hotspot = (await actionLocator(page, 'light-hotspot')).locator;
    const area = await hotspot.boundingBox();
    assert(area, 'Light observation surface has no drag area');
    await page.mouse.move(area.x + area.width * .3, area.y + area.height * .35);
    await page.mouse.down();
    await page.mouse.move(area.x + area.width * .66, area.y + area.height * .54, { steps: 8 });
    await page.mouse.up();
    await stage.frame.waitForFunction(() => {
      const light = window.__blueBench.lastDraw?.light;
      return light && Math.abs(light.x - .66) < .04 && Math.abs(light.y - .54) < .04;
    }, {}, { timeout: 6000 });
    run.checks.dragMovedLight = true;

    await action('reduce-red-component', 'red-slider', 'input', async locator => { await locator.press('Home'); }, { scene: 5, 'light.red': 0 });
    await action('enter-snow', 'next', 'click', click, { scene: 10 }, 10);
    if (pair === 1) await capture('10');
    await action('pause-snow', 'snow-toggle', 'click', click, { scene: 10, 'snow.paused': true });
    const paused = await stage.frame.evaluate(() => window.__blueBench.lastDraw.snow);
    const tracked = await action('track-snow', 'snow-target', 'pointerdown', locator => locator.click({ position: { x: 400, y: 245 } }),
      { scene: 10, 'snow.paused': true, 'snow.selectedId': { present: true }, 'snow.selectedX': [.44, .63], 'snow.selectedY': [.31, .5] });
    await action('resume-snow', 'snow-toggle', 'click', click, { scene: 10, 'snow.paused': false, 'snow.selectedId': tracked.facts.snow.selectedId });
    run.checks.snowPauseTrackResume = paused.paused;

    await action('enter-vent-archive', 'next', 'click', click, { scene: 14, quiet: true }, 14);
    if (pair === 1) await capture('14');
    await action('revisit-light', 'go-05', 'click', click, { scene: 5, 'light.red': 0 }, 5);
    const stageAgain = await stageLocator(page);
    assert.strictEqual(stageAgain.frame, stage.frame, 'The shared stage must survive a return visit');
    assert(await stageAgain.locator.evaluate((canvas, original) => canvas === original, stageIdentity), 'Revisiting must keep the original stage canvas');
    run.checks.sameStageOnRevisit = true;
    run.checks.overlayPhotoDecodes = true;

    const stableWindowMs = 1000;
    const stableStart = await page.evaluate(() => {
      window.__blueBench.mark('stable:start');
      return window.__blueBench.marks['stable:start'];
    });
    await new Promise(resolve => setTimeout(resolve, stableWindowMs));
    const stableEnd = await page.evaluate(() => {
      window.__blueBench.mark('stable:end');
      return window.__blueBench.marks['stable:end'];
    });
    const painter = await stage.frame.evaluate(({ start, end }) => window.__blueBench.draws.filter(draw => draw.at >= start && draw.at <= end), { start: stableStart, end: stableEnd });
    run.steady = {
      durationMs: elapsed(stableStart, stableEnd), actualCanvasDraws: painter.length,
      actualCanvasIntervalsMs: quantiles(painter.slice(1).map((frame, index) => frame.at - painter[index].at)),
      actualCanvasDrawsPerSecond: round(painter.length * 1000 / (stableEnd - stableStart)),
    };
    const tracePath = path.join(output, `${pair}-${arm}.trace.json`);
    const trace = await readTrace(session);
    await writeFile(tracePath, trace);
    processCompositorTrace(trace, run);
    const longTasks = await page.evaluate(() => window.__blueBench.supportsLongTasks ? window.__blueBench.longTasks : null);
    run.longTasks = longTasks;
    run.protocol = await page.evaluate(() => window.__blueBench.operations);
    run.actions.forEach(entry => {
      const overlaps = longTasks?.filter(task => task.at < entry.readyAt && task.at + task.duration > entry.inputAt);
      entry.longTasksInWindow = overlaps ?? null;
      entry.maxLongTaskMs = overlaps ? round(Math.max(0, ...overlaps.map(task => task.duration))) : null;
    });
    assert.deepEqual(run.errors, [], `${arm}: observed uncaught page errors`);
    return run;
  } catch (error) {
    run.failure = String(error.stack ?? error);
    run.failureFrames = await Promise.all(page.frames().map(async frame => {
      try {
        return await frame.evaluate(() => ({
          title: document.title,
          recordedDraw: window.__blueBench?.lastDraw,
          painterFacts: window.__blueStage?.read(),
        }));
      } catch { return { url: frame.url() }; }
    }));
    await page.screenshot({ path: path.join(output, `${pair}-${arm}-failure.png`), timeout: 4000 }).catch(() => {});
    await writeFile(path.join(output, `${pair}-${arm}-failure.json`), JSON.stringify(run, null, 2));
    throw error;
  } finally {
    await context.close();
  }
}

function compare(runs) {
  const names = ['cold', ...runs[0].actions.map(item => item.name)];
  return Object.fromEntries(names.map(name => {
    const entry = run => name === 'cold' ? run.cold : run.actions.find(item => item.name === name);
    const metric = item => item.compositor.firstFrameAfterPaintMs;
    const byArm = arm => runs.filter(run => run.arm === arm).map(entry);
    const guoling = quantiles(byArm('guoling').map(metric));
    const direct = quantiles(byArm('direct').map(metric));
    const difference = guoling.median == null || direct.median == null ? null : round(guoling.median - direct.median);
    const extraBudget = name === 'cold' ? Math.max(100, .15 * (direct.median ?? 0)) : 1000 / 60;
    const observed = arm => quantiles(byArm(arm).map(item => item.visibleOperableObservedMs));
    const purePainter = arm => quantiles(byArm(arm).map(item => item.painterFeedbackMs ?? item.firstPainterMs));
    return [name, {
      guoling, direct, guolingExtraMs: difference, extraBudgetMs: round(extraBudget),
      dueToTraceLimitations: guoling.samples !== pairCount || direct.samples !== pairCount,
      extraTargetMet: guoling.samples === pairCount && direct.samples === pairCount ? difference <= extraBudget : null,
      guolingWithin50ms: name !== 'cold' && guoling.samples === pairCount ? guoling.median <= 50 : null,
      visibleOperableObservedMs: { guoling: observed('guoling'), direct: observed('direct') },
      actualPainterUpdateMs: { guoling: purePainter('guoling'), direct: purePainter('direct') },
    }];
  }));
}

await mkdir(output, { recursive: true });
const installedBrowser = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'ms-playwright', 'chromium-1234', 'chrome-win64', 'chrome.exe');
const executablePath = process.env.BLUE_BENCH_CHROMIUM ?? (installedBrowser && existsSync(installedBrowser) ? installedBrowser : undefined);
const headless = options.includes('--headless');
const browser = await chromium.launch({ executablePath, headless });
const report = {
  inputs, viewport, deviceScaleFactor: 1, headless, browser: browser.version(), executablePath: executablePath ?? chromium.executablePath(),
  order: [], runs: [], targetPairs: pairCount, inputsBytes: {},
  matchedAssets,
  clocks: 'Trusted event and actual Canvas draw in page clock. The first following compositor event and filmstrip sample in a matched Chromium trace. Cold compositor clock follows observed operability; painter and parser anchors are separate. Renderer input readiness includes the browser actionability and font / media checks. Compositor events are not physical display telemetry.',
  limitations: 'One 1600×900 offline desktop Chromium environment. Companion full-work and web-package checks are separate. Guoling extra cost is reflected in the median difference, not an all-device guarantee.',
};
const reportPath = path.join(output, 'comparison.json');
const persist = () => writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
try {
  for (const [arm, source] of Object.entries(inputs)) report.inputsBytes[arm] = (await stat(source)).size;
  for (let pair = 1; pair <= pairCount; pair++) {
    for (const arm of pair % 2 === 1 ? ['guoling', 'direct'] : ['direct', 'guoling']) {
      report.order.push({ pair, arm });
      console.log(`Pair ${pair} ${arm}`);
      report.runs.push(await sample(browser, arm, pair));
      await persist();
    }
  }
  report.comparison = compare(report.runs);
  await persist();
  console.log(reportPath);
} catch (error) {
  report.error = String(error.stack ?? error);
  await persist();
  throw error;
} finally {
  await browser.close();
}
