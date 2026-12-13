import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron, expect } from '@playwright/test';

// `node verify-edit.mjs <assembly manifest>` from the repository root.
// All edit and save actions apply to a fresh copy in the evidence workspace.
const root = path.resolve(import.meta.dirname, '../../../../..');
const [manifestName] = process.argv.slice(2);
if (!manifestName) throw new Error('Provide the full remake assembly manifest path.');
const manifest = JSON.parse(await readFile(path.resolve(manifestName), 'utf8'));
const source = path.resolve(manifest.artifacts.glx.path);
const sourceDigest = async () => createHash('sha256').update(await readFile(source)).digest('hex');
const unchanged = await sourceDigest();
const base = path.join(root, 'output/runtime-first-blue-descent-20261120/editability');
await mkdir(base, { recursive: true });
const evidence = await mkdtemp(path.join(base, 'run-'));
const workspace = path.join(evidence, 'workspace');
await mkdir(workspace);
const copyName = '深蓝之下-编辑验收副本.glx';
const copyPath = path.join(workspace, copyName);
const alternate = path.join(workspace, 'edit-probe-photo.jpg');
await copyFile(source, copyPath);
await copyFile(path.join(import.meta.dirname, '../media/tubeworms-tempus-fugit-noaa.jpg'), alternate);

const changedTitle = '深海之下';
const changedStateName = '判断记录 · 编辑验证';
const errors = [];
const facts = { source, copy: copyPath, evidence, errors, status: 'failed' };
let phase = 'launch';

async function launch(name) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => typeof value === 'string'
    && key !== 'ELECTRON_RUN_AS_NODE' && !/(?:API_KEY|TOKEN|SECRET|CREDENTIAL)/i.test(key)));
  const app = await electron.launch({ cwd: root,
    args: ['.', `--user-data-dir=${path.join(evidence, `${name}-profile`)}`],
    env: { ...env, VITE_DEV_SERVER_URL: '', COURSEWARE_E2E_BACKGROUND: '1' } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  page.on('pageerror', error => errors.push({ name, message: error.message }));
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setContentSize(1600, 1000);
    window.setPosition(0, 0);
    window.setSkipTaskbar(true);
    window.setOpacity(0);
    window.showInactive();
  });
  return { app, page };
}

async function close(instance) {
  if (!instance) return;
  await instance.app.evaluate(({ app, BrowserWindow }) => {
    BrowserWindow.getAllWindows().forEach(window => window.destroy());
    app.exit(0);
  }).catch(() => undefined);
  await instance.app.close().catch(() => undefined);
}

async function openCopy({ app, page }) {
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, workspace);
  await page.getByLabel('切换工作空间', { exact: true }).click();
  await page.getByRole('button', { name: '选择其他工作空间文件夹…', exact: true }).click();
  await page.getByRole('tree', { name: '工作空间文件' }).getByRole('button', { name: copyName, exact: true }).dblclick();
  const frame = page.locator('.course-editor-frame:visible');
  await expect(frame).toBeVisible();
  if (await frame.getAttribute('data-editor-mode') !== 'deep') {
    await frame.getByRole('button', { name: '在编辑器中打开', exact: true }).click();
  }
  await expect(frame).toHaveAttribute('data-editor-mode', 'deep');
  const documentId = await frame.getAttribute('data-document-id');
  assert(documentId, 'Opened a formal editor document');
  return documentId;
}

async function discover(page, documentId) {
  return page.evaluate(async id => {
    const { model } = await window.desktopAPI.documents.read(id);
    if (model.kind !== 'course-v10') throw new Error('Expected a canonical GLX course');
    const { project } = model;
    const at = number => project.instances[project.rootIds[number - 1]];
    const find = (container, key, test = () => true) => {
      for (const instanceId of container.childIds) {
        const instance = project.instances[instanceId];
        const implementation = instance.implementationOverride ?? project.definitions[instance.definitionId].implementation;
        if (implementation.kind === 'builtin' && implementation.key === key && test(instance)) return instance.id;
      }
      throw new Error(`Missing ${key} in ${container.container.title}`);
    };
    const opening = at(1), media = at(12), vent = at(14), judgment = at(18);
    const title = find(opening, 'guoling.text', instance => instance.data.content.inlines.some(run => run.text?.includes('深蓝之下')));
    const picture = find(vent, 'guoling.image');
    const video = find(media, 'guoling.video');
    return { opening: opening.id, media: media.id, vent: vent.id, judgment: judgment.id,
      title, picture, video, stateId: judgment.container.presentation.states[0].id };
  }, documentId);
}

async function read({ page }, documentId, targets) {
  return page.evaluate(async ({ id, targets }) => {
    const { model, dirty, revision, undoDepth, redoDepth } = await window.desktopAPI.documents.read(id);
    const { project } = model;
    const instance = key => project.instances[targets[key]];
    const state = instance('judgment').container.presentation.states.find(value => value.id === targets.stateId);
    return { dirty, revision, undoDepth, redoDepth, rootIds: project.rootIds,
      content: instance('title').data.content, image: instance('picture').data.assetId,
      pictureFrame: instance('picture').frame, video: instance('video').data,
      state, shared: project.global, sharedUnderlay: project.global.underlay.map(id => project.instances[id]) };
  }, { id: documentId, targets });
}

async function applyEdits(app, documentId, targets, original) {
  const firstText = original.content.inlines.find(run => run.type === 'text' || typeof run.text === 'string');
  assert(firstText, 'Formal native title has an editable text run');
  const content = { ...original.content, inlines: [{ ...firstText, text: changedTitle }] };
  const playbackRate = original.video.playbackRate === 1.25 ? 1.5 : 1.25;
  const result = await app.evaluate(async ({ app }, input) => {
    const { createRequire } = process.getBuiltinModule('node:module');
    const requireProduct = createRequire(`${app.getAppPath()}/package.json`);
    const host = requireProduct('./dist-electron/main/workbench/documentHost.js').documentHost();
    const runId = `blue-remake-native-${Date.now()}`;
    await host.tools.beginRun({ runId, actor: 'human', documents: [{ documentId: input.documentId, writable: [{ kind: 'document' }] }],
      fileAccess: { permission: 'workspace', workspaceRoot: input.workspace } });
    try {
      await host.tools.loadToolFamilies(runId, ['content', 'media', 'layout', 'navigation']);
      const targets = input.targets;
      const issueObject = (surfaceId, instanceId) => host.tools.issueTarget(runId, input.documentId, { kind: 'course-instance', surfaceId, instanceId });
      const [title, picture, video, page] = await Promise.all([
        issueObject(targets.opening, targets.title), issueObject(targets.vent, targets.picture),
        issueObject(targets.media, targets.video),
        host.tools.issueTarget(runId, input.documentId, { kind: 'course-surface', surfaceId: targets.judgment }),
      ]);
      return await host.tools.execute(runId, 'edit-copy', { name: 'batch', input: { operations: [
        { name: 'object.update', input: { target: title, properties: { data: { content: input.content } } } },
        { name: 'media.apply', input: { target: picture, source: input.alternate } },
        { name: 'object.update', input: { target: video, properties: { data: { playbackRate: input.playbackRate } } } },
        { name: 'presentation.update', input: { target: page, action: 'rename', state: targets.stateId, title: input.changedStateName } },
      ] } });
    } finally { await host.tools.stop(runId); }
  }, { documentId, targets, workspace, alternate, content, playbackRate, changedStateName });
  assert.equal(result.kind, 'document-operation', JSON.stringify(result));
  assert.equal(result.result.status, 'applied', JSON.stringify(result));
  return { result, playbackRate };
}

function authorValues({ content, image, pictureFrame, video, state, shared, sharedUnderlay, rootIds }) {
  return { content, image, pictureFrame, video, state, shared, sharedUnderlay, rootIds };
}

async function visibleFrame(page, selector, message) {
  let element;
  await expect.poll(async () => {
    for (const frame of page.frames()) {
      const candidate = frame.locator(selector);
      if (await candidate.first().isVisible().catch(() => false)) {
        element = candidate.first();
        return true;
      }
    }
    return false;
  }, { message, timeout: 15000 }).toBe(true);
  return element;
}

// Chromium's locator click rejects the transformed Slide iframe's local pixel
// coordinates. Map the actual button through each iframe to the main viewport.
async function clickInTransformedFrame(page, target) {
  const local = await target.evaluate(button => {
    const bounds = button.getBoundingClientRect();
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    return { x, y, hit: button.contains(document.elementFromPoint(x, y)) };
  });
  assert.equal(local.hit, true, 'Author button has an unobstructed local hit point');
  const handle = await target.elementHandle();
  let frame = await handle.ownerFrame();
  let point = { x: local.x, y: local.y };
  while (frame?.parentFrame()) {
    const iframe = await frame.frameElement();
    const geometry = await iframe.evaluate(element => ({ rect: element.getBoundingClientRect().toJSON(),
      width: element.offsetWidth, height: element.offsetHeight, left: element.clientLeft, top: element.clientTop }));
    const painted = frame.parentFrame() === page.mainFrame() ? await iframe.boundingBox() : geometry.rect;
    assert(painted?.width && painted.height && geometry.width && geometry.height, 'Frame has actual input geometry');
    point = { x: painted.x + (geometry.left + point.x) * painted.width / geometry.width,
      y: painted.y + (geometry.top + point.y) * painted.height / geometry.height };
    frame = frame.parentFrame();
  }
  await page.mouse.click(point.x, point.y);
  return point;
}

// Sample actual pixels so the assertion does not confuse rAF callbacks with painting.
const painted = canvas => canvas.evaluate(element => {
  const sample = element.ownerDocument.createElement('canvas');
  sample.width = 32;
  sample.height = 18;
  const context = sample.getContext('2d');
  context.drawImage(element, 0, 0, sample.width, sample.height);
  return [...context.getImageData(0, 0, sample.width, sample.height).data];
});

let warm, cold;
try {
  warm = await launch('warm');
  facts.warmPid = await warm.app.evaluate(() => process.pid);
  phase = 'open-copy';
  const id = await openCopy(warm);
  const targets = await discover(warm.page, id);
  const original = await read(warm, id, targets);
  facts.targets = targets;
  facts.originalRevision = original.revision;
  phase = 'native-edit';
  const edits = await applyEdits(warm.app, id, targets, original);
  const edited = await read(warm, id, targets);
  assert(edited.content.inlines.some(run => run.text === changedTitle));
  assert.notEqual(edited.image, original.image, 'Replaced the picture resource');
  assert.deepEqual(edited.pictureFrame, original.pictureFrame, 'Picture frame preserved through replacement');
  assert.equal(edited.video.playbackRate, edits.playbackRate);
  assert.equal(edited.state.title, changedStateName);
  assert.deepEqual(edited.state.overrides, original.state.overrides);
  assert.deepEqual(edited.sharedUnderlay, original.sharedUnderlay, 'Shared runtime source and parameters preserved');
  facts.edit = { revision: edited.revision, title: changedTitle, image: edited.image, playbackRate: edits.playbackRate, state: edited.state.title };

  phase = 'history';
  const toolbar = warm.page.locator('.course-editor-frame:visible .course-light-tools');
  await toolbar.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(async () => authorValues(await read(warm, id, targets))).toEqual(authorValues(original));
  await toolbar.getByRole('button', { name: '重做', exact: true }).click();
  await expect.poll(async () => authorValues(await read(warm, id, targets))).toEqual(authorValues(edited));
  facts.history = { undo: true, redo: true };

  phase = 'native-save';
  await toolbar.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(async () => (await read(warm, id, targets)).dirty).toBe(false);
  const saved = await read(warm, id, targets);
  facts.savedRevision = saved.revision;
  await close(warm);
  warm = undefined;

  phase = 'cold-reopen';
  cold = await launch('cold');
  facts.coldPid = await cold.app.evaluate(() => process.pid);
  assert.notEqual(facts.coldPid, facts.warmPid);
  const reopenedId = await openCopy(cold);
  const reopened = await read(cold, reopenedId, targets);
  assert.equal(reopened.dirty, false);
  assert.deepEqual(authorValues(reopened), authorValues(saved));
  await expect(cold.page.locator(`[data-component-instance="${targets.title}"]:visible`).getByText(changedTitle, { exact: true })).toBeVisible();
  facts.coldRevision = reopened.revision;

  phase = 'cold-stage';
  await cold.page.getByRole('group', { name: '画布模式', exact: true }).getByRole('button', { name: '试运行', exact: true }).click();
  const canvas = await visibleFrame(cold.page, 'canvas[data-blue-world]', 'Expected the authored water canvas to render in Electron');
  await expect(canvas).toHaveAttribute('data-blue-scene', '1');
  const firstPaint = await painted(canvas);
  assert(firstPaint.some((value, index) => index % 4 !== 3 && value > 0), 'Water canvas has actual visible color');
  await expect.poll(() => painted(canvas)).not.toEqual(firstPaint);
  await cold.page.screenshot({ path: path.join(evidence, 'cold-opening.png') });
  const realm = await canvas.elementHandle();
  const next = await visibleFrame(cold.page, 'button[data-blue-action="next"]', 'Expected the author navigation in trial mode');
  const pointer = await clickInTransformedFrame(cold.page, next);
  await expect.poll(() => realm.getAttribute('data-blue-scene')).toBe('2');
  assert.equal(await realm.evaluate(element => element.isConnected), true);
  facts.sharedRuntime = { visible: true, painting: true, authorSourcePreserved: true, scenes: [1, 2], retainedCanvas: true, pointer };
  await cold.page.screenshot({ path: path.join(evidence, 'cold-trial.png') });
  assert.deepEqual(errors, []);
  assert.equal(await sourceDigest(), unchanged, 'Preserved the unmodified delivery original');
  facts.originalUnchanged = true;
  facts.status = 'passed';
} catch (error) {
  facts.failure = { phase, message: String(error.stack ?? error) };
  const page = cold?.page ?? warm?.page;
  if (page) await page.screenshot({ path: path.join(evidence, `error-${phase}.png`), timeout: 5000 }).catch(() => undefined);
  throw error;
} finally {
  await close(warm);
  await close(cold);
  await writeFile(path.join(evidence, 'result.json'), `${JSON.stringify(facts, null, 2)}\n`);
  console.log(JSON.stringify({ status: facts.status, evidence, phase }));
}
