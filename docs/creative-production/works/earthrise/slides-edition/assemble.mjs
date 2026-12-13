import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withOfficialHost } from '../src/gateway.mjs';
import { designSize, layout, namedStates, palette, slides } from './deck.mjs';
import { indexDocument, stageDocument } from './stage.mjs';

const output = path.resolve(process.argv[2] ?? 'output/commercial-slides-20261121/earth/delivery');
const title = '地出 · 一扇窗之外 · Slides';
const buildName = '地出 · 一扇窗之外 · Slides';
const port = Number(process.env.GUOLING_EARTH_SLIDES_PORT ?? '45602');
const media = path.resolve(import.meta.dirname, '../media');
const products = { glx: buildName + '.glx', html: buildName + '.html', zip: buildName + '-网页包.zip' };
await mkdir(output, { recursive: true });
for (const name of Object.values(products)) {
  try {
    await stat(path.join(output, name));
    throw new Error('Existing delivery will be preserved. Use a new directory: ' + name);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
const build = await mkdtemp(path.join(output, '.assembly-'));
const workspace = path.join(build, 'workspace');
const source = path.join(workspace, 'source');
const details = path.join(build, 'evidence');
await mkdir(path.join(source, 'media'), { recursive: true });
const file = (name) => path.join(source, 'media', name);
const box = ({ x, y, width, height }) => ({ width, height, transform: [1, 0, 0, 1, x, y] });
const summary = { title, build, output, products, pages: [], stage: [], deliveries: [] };
const initialStates = { field: 'empty', roll: '3541' };
const journal = () => writeFile(path.join(build, 'assembly.json'), JSON.stringify(summary, null, 2));

function nativeInput(node) {
  const { type, x, y, width, height, label } = node;
  if (type === 'text') {
    return { name: 'object.insert', input: { kind: 'text', x, y, width, height, label, text: node.text, appearance: node.appearance } };
  }
  if (type === 'line') {
    return { name: 'object.insert', input: { kind: 'shape', shapeType: 'rectangle', x, y, width, height, label,
      appearance: { fillColor: node.fill, fillOpacity: 1, borderWidth: 0 } } };
  }
  if (type === 'image') {
    return { name: 'media.insert', input: { source: file(node.asset), fit: node.fit, frame: box(node) } };
  }
  throw new Error('Unknown deck object: ' + type);
}

const preflight = await stageDocument({});
const mediaFiles = new Set([...preflight.matchAll(/\bsrc="media\/([^"]+)"/g)].map(match => match[1]));
for (const page of slides) {
  for (const node of page.objects) if (node.asset) mediaFiles.add(node.asset);
}
await Promise.all([...mediaFiles].map(name => copyFile(path.join(media, name), file(name))));
console.log('BUILD', build);

await withOfficialHost({ workspace, evidence: details, port }, async (call) => {
  await call('tools.load', { names: [
    'project.list', 'project.apply', 'batch', 'object.insert', 'object.update', 'course.configure',
    'surface.configure', 'media.insert', 'document.export', 'presentation.update'
  ] });
  const { data: created } = await call('file.create', { name: products.glx, kind: 'course-v10' });
  const target = created.target;
  summary.document = target;
  const { data: first } = await call('project.apply', {
    path: created.course.surfaces[0].path, intent: 'surface.title', title: slides[0].title
  });
  const { data: remainder } = await call('project.apply', {
    path: 'pages', intent: 'surface.add', pages: slides.slice(1).map(page => ({ kind: 'slide', title: page.title }))
  });
  const formal = [first.targets[0], ...remainder.targets];
  assert.equal(formal.length, slides.length);
  summary.pages = formal.map((page, index) => ({ ...page, key: slides[index].key, title: slides[index].title }));
  const sceneIds = Object.fromEntries(summary.pages.map(page => [page.key, page.surfaceId]));
  summary.sceneIds = sceneIds;
  await journal();

  await call('course.configure', { target, settings: {
    title, background: { color: palette.ground },
    playback: { controls: 'none', keyboardNavigation: true, hostNavigation: 'intentionally-hidden' }
  } });
  await call('surface.configure', { target: formal[0].target, settings: {
    resize: { designSize, mode: 'preserve', surfaceIds: formal.map(page => page.surfaceId), includeGlobal: true }
  } });
  await call('batch', { operations: formal.map(page => ({
    name: 'surface.configure', input: { target: page.target, settings: { background: { mode: 'inherit' } } }
  })) }, 'scene-page-backgrounds');
  const catalog = await call('project.list', { limit: 100 });
  assert.ok(JSON.stringify(catalog).includes('global/overlay.json'), 'Observed official shared overlay');

  const sceneStates = {};
  for (const page of summary.pages) {
    if (!namedStates[page.key]) continue;
    page.states = [];
    const endpoints = {};
    for (const spec of namedStates[page.key]) {
      const result = await call('presentation.update', {
        target: page.target, action: 'add', title: spec.title
      }, 'register-' + page.key + '-' + spec.key);
      const state = result.states?.[0];
      assert.ok(state?.target && state.stateId);
      const batch = await call('batch', { target: state.target, operations: spec.objects.map(nativeInput) },
        'native-state-' + page.key + '-' + spec.key);
      assert.equal(batch.products?.length, spec.objects.length);
      page.states.push({ ...state, key: spec.key, title: spec.title, objects: batch.products });
      endpoints[spec.key] = { stateId: state.stateId, title: spec.title };
    }
    const initial = initialStates[page.key];
    for (const action of ['set-initial', 'set-thumbnail']) {
      await call('presentation.update', { target: page.target, action, state: endpoints[initial].stateId },
        action + '-' + page.key);
    }
    sceneStates[page.key] = { initial, endpoints };
  }
  summary.sceneStates = sceneStates;
  await journal();
  for (const layer of [
    // The project tool admits media from the staged sibling directory into the authored resource table.
    { file: 'earth-stage.html', source: await stageDocument(sceneIds, sceneStates), frame: layout.camera, label: '持续摄影与取证台 · 窗缘、快门和纸封' },
    { file: 'chapter-index.html', source: indexDocument(sceneIds), frame: { x: 78, y: 26, width: 1770, height: 74 }, label: '地出 · 正式页码与章节' }
  ]) {
    const from = path.join(source, layer.file);
    await writeFile(from, layer.source);
    const { data } = await call('project.apply', { path: 'global/overlay.json', intent: 'insert', from, region: box(layer.frame) }, layer.file);
    assert.equal(data.insertedIds.length, 1);
    await call('object.update', { path: data.path, properties: { label: layer.label } }, 'global-label');
    summary.stage.push({ label: layer.label, path: data.path, diagnostics: data.diagnostics });
  }

  for (const [index, page] of summary.pages.entries()) {
    const { objects } = slides[index];
    const batch = await call('batch', { target: page.target, operations: objects.map(nativeInput) }, 'native-' + page.key);
    assert.equal(batch.products?.length, objects.length);
    page.objects = batch.products;
  }
  await journal();
  const { data: saved } = await call('file.save', { target });
  assert.equal(saved.currentRevision, saved.savedRevision);
  assert.equal(saved.dirty, false);
  summary.saved = saved;
  await journal();
  for (const [format, destination] of [['html-offline', products.html], ['web-package', products.zip]]) {
    const { data } = await call('document.export', { target, format, destination });
    if (data.exportedRevision != null) assert.equal(data.exportedRevision, saved.savedRevision);
    summary.deliveries.push({ format, ...data });
    await journal();
  }
});

for (const [key, name] of Object.entries(products)) {
  await copyFile(path.join(workspace, name), path.join(output, name));
  console.log(key.toUpperCase(), path.join(output, name));
}
