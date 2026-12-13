import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { withOfficialHost } from '../src/gateway.mjs';
import { pressureHTML } from '../src/programs.mjs';
import * as diagrams from '../src/diagrams.mjs';
import { buildHotspotEnhancement, buildHotspotHTML, buildNavigationHTML } from './controls.mjs';
import { canvas, files, graphics, projectTitle, scenes } from './scenes.mjs';
import { buildStageEnhancement, buildStageHTML } from './stage-world.mjs';

const { values } = parseArgs({ options: { samples: { type: 'boolean' }, out: { type: 'string' }, port: { type: 'string' } } });
const selected = scenes.map((scene, offset) => ({ ...scene, index: offset + 1 }))
  .filter(scene => !values.samples || [5, 10, 14].includes(scene.index));
const out = path.resolve(values.out ?? path.join('output/runtime-first-blue-descent-20261120', values.samples ? 'samples' : 'full'));
const port = Number(values.port ?? (values.samples ? 45481 : 45480));
const caseName = values.samples ? '深蓝之下-样板' : '深蓝之下-Runtime-first';
const mediaRoot = path.resolve(import.meta.dirname, '../media');
await mkdir(out, { recursive: true });
const workspace = await mkdtemp(path.join(out, 'assembly-'));
const inputRoot = path.join(workspace, 'inputs');
const evidence = path.join(workspace, 'evidence');
await mkdir(inputRoot, { recursive: true });
const manifest = { caseName, projectTitle, workspace, evidence, sample: Boolean(values.samples), pages: [], globals: [] };
const saveManifest = () => writeFile(path.join(workspace, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
await saveManifest();
console.log('ASSEMBLY', workspace);

function frame({ x, y, width, height }) { return { width, height, transform: [1, 0, 0, 1, x, y] }; }
const objects = selected.flatMap(scene => [...scene.objects, ...(scene.states ?? []).flatMap(state => state.objects)]);
const inputs = {};
for (const key of new Set(objects.filter(object => ['image', 'graphic', 'video'].includes(object.type)).map(object => object.key))) {
  const filename = files[key] ?? `${key}.png`;
  const target = path.join(inputRoot, filename);
  if (files[key]) await copyFile(path.join(mediaRoot, files[key]), target);
  else {
    assert(graphics[key], `Missing graphic ${key}`);
    await sharp(Buffer.from(graphics[key])).png().toFile(target);
  }
  inputs[key] = target;
}

// Keep the same offline font subsets in both GLX cases and the direct comparison.
// Start with the reviewed glyphs and include the remake's new copy and controls.
async function prepareFonts() {
  const sourceDirectory = path.join(mediaRoot, 'tools', 'font-temp');
  const oldCharacters = (await readFile(path.join(mediaRoot, 'font-characters.txt'), 'utf8')).replace(/^\uFEFF/, '');
  const controls = await readFile(path.join(import.meta.dirname, 'controls.mjs'), 'utf8');
  const characters = [...new Set(oldCharacters + JSON.stringify(scenes).replace(/\\n/g, '') + controls)].join('');
  const characterFile = path.join(inputRoot, 'font-characters.txt');
  await writeFile(characterFile, characters, 'utf8');
  const fonts = [];
  for (const [family, weight, filename] of [
    ['Blue Descent Sans', 500, 'noto-sans-sc-500'],
    ['Blue Descent Sans', 700, 'noto-sans-sc-700'],
    ['Blue Descent Serif', 500, 'noto-serif-sc-500'],
  ]) {
    const pathname = path.join(inputRoot, filename + '.ttf');
    execFileSync('python', ['-m', 'fontTools.subset', path.join(sourceDirectory, filename + '-full.ttf'),
      `--text-file=${characterFile}`, `--output-file=${pathname}`, '--layout-features=*', '--name-IDs=*',
      '--name-languages=*', '--notdef-glyph', '--notdef-outline', '--recommended-glyphs'], { windowsHide: true });
    fonts.push({ family, weight, path: pathname });
  }
  return fonts;
}

manifest.fonts = await prepareFonts();
const fontFace = async ({ family, weight, path: filename }) => `@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:block;src:url(data:font/ttf;base64,${(await readFile(filename)).toString('base64')}) format('truetype');}`;
const fontCSS = await Promise.all(manifest.fonts.map(fontFace));
const theme = path.join(inputRoot, 'theme.css');
await writeFile(theme, fontCSS.join('\n') + '\n:root{color-scheme:dark}');
manifest.inputs = inputs;

const renderDiagram = {
  route: diagrams.routeHTML, plankton: diagrams.planktonHTML, zones: diagrams.zonesHTML,
  pressure: pressureHTML, adaptation: diagrams.adaptationHTML, chemistry: diagrams.chemistryHTML,
  symbiosis: diagrams.symbiosisHTML, routes: diagrams.routesHTML, sources: diagrams.sourcesHTML,
};

function insertNative(object) {
  const { type, label, x, y, width, height } = object;
  if (type === 'text') {
    return { name: 'object.insert', input: { kind: 'text', text: object.text, label, x, y, width, height, appearance: object.appearance } };
  }
  if (type === 'shape') {
    return { name: 'object.insert', input: { kind: 'shape', shapeType: 'rectangle', label: label ?? '版式分隔线',
      x, y, width, height, appearance: { fillColor: object.fill, fillOpacity: object.opacity ?? 1, borderWidth: 0 } } };
  }
  assert(['image', 'graphic', 'video'].includes(type) && inputs[object.key], `Unknown object ${type}/${object.key}`);
  return { name: 'media.insert', input: { source: inputs[object.key], fit: object.fit, frame: frame(object) } };
}

async function insertSource(call, scope, label, rectangle, html, enhancement, style) {
  const sourcePath = path.join(inputRoot, `${label}.html`);
  await writeFile(sourcePath, html, 'utf8');
  const inserted = (await call('project.apply', { path: scope, intent: 'insert', from: sourcePath, region: frame(rectangle) }, label)).data;
  assert.equal(inserted.insertedIds.length, 1, `${label} must remain one editable Source`);
  const authorEntry = inserted.files.find(file => file.type === 'source' && !file.path.includes('.dependencies/'))?.path;
  if (enhancement) {
    assert(authorEntry, `${label} has no official Source entry`);
    const mount = enhancement.replace('export default function enhance', 'function enhance');
    const source = `${mount}\nexport default { document: 'web', mount(context) {\n  const cleanup = enhance(context);\n  return { update() {}, dispose() { cleanup?.(); } };\n} };\n`;
    await call('project.apply', { path: authorEntry, intent: 'content', content: source }, `${label}-source`);
  }
  await call('object.update', { path: inserted.path, properties: { label: rectangle.label ?? label, ...(style && { style }) } }, `${label}-label`);
  return { id: inserted.insertedIds[0], path: inserted.path, from: sourcePath };
}

async function paint(call, page, entries, target, stateKey, links) {
  const group = stateKey ? `${page.key}-${stateKey}` : page.key;
  let pending = [];
  async function flush() {
    if (!pending.length) return;
    const result = await call('batch', { target, operations: pending.map(insertNative) }, `${group}-native`);
    for (const [index, source] of pending.entries()) {
      const product = result.products?.find(value => value.operationIndex === index);
      assert(product?.instanceId, `No official object identity for ${group}/${index}`);
      page.objects.push({ stateKey, source, ...product });
      if (source.to) links.push({ page, source, nodeId: product.instanceId });
      if (source.type === 'video') await call('object.update', { target: product.target, properties: {
        label: source.label, data: { title: source.label, autoplay: false, muted: true, loop: false, showControls: true, clickToToggle: true },
      } }, `${page.key}-archive-video-controls`);
    }
    pending = [];
  }
  for (const object of entries) {
    if (!['program', 'hotspot'].includes(object.type)) { pending.push(object); continue; }
    assert(!stateKey, 'The remake only uses independent local programs on the base scene');
    await flush();
    const hotspot = object.type === 'hotspot';
    // Sandboxed documents already consume the official project theme and its font resources.
    const html = hotspot ? buildHotspotHTML(object.key) : renderDiagram[object.key](page.surfaceId);
    const enhancement = hotspot ? buildHotspotEnhancement(object.key) : undefined;
    const inserted = await insertSource(call, page.path, `${group}-${object.key}`, object, html, enhancement);
    page.programs.push({ key: object.key, ...inserted });
  }
  await flush();
}

try {
  await withOfficialHost({ workspace, evidence, port }, async call => {
    await call('tools.load', { names: ['project.list', 'project.apply', 'batch', 'object.update', 'object.insert', 'media.insert',
      'presentation.update', 'interaction.update', 'course.configure', 'surface.configure', 'document.export'] });
    const created = (await call('file.create', { name: caseName + '.glx', kind: 'course-v10' })).data;
    manifest.documentTarget = created.target;
    const first = (await call('project.apply', { path: created.course.surfaces[0].path, intent: 'surface.title', title: selected[0].name })).data.targets[0];
    const later = (await call('project.apply', { path: 'pages', intent: 'surface.add', pages: selected.slice(1).map(scene => ({ kind: 'slide', title: scene.name })) })).data.targets;
    assert.equal(later.length + 1, selected.length);
    manifest.pages = [first, ...later].map((page, offset) => ({ ...page, key: selected[offset].key, name: selected[offset].name,
      index: selected[offset].index, objects: [], programs: [], states: {} }));
    const pageMap = new Map(manifest.pages.map(page => [page.key, page]));
    await call('course.configure', { target: created.target, settings: { title: projectTitle, background: { color: '#04111d' },
      playback: { controls: 'none', keyboardNavigation: true, hostNavigation: 'intentionally-hidden' },
      designTokens: { fonts: [{ id: 'body', label: '正文与图注', fontFamily: 'Blue Descent Sans' }, { id: 'display', label: '主标题', fontFamily: 'Blue Descent Serif' }],
        colors: [{ id: 'paper', label: '正文', color: '#f2eee4' }, { id: 'water', label: '水体和互动', color: '#8bd9d1' }, { id: 'energy', label: '观察光与能量', color: '#efc187' }] } } });
    await call('surface.configure', { target: first.target, settings: { resize: { designSize: canvas, mode: 'preserve',
      surfaceIds: manifest.pages.map(page => page.surfaceId), includeGlobal: true } } });
    await call('batch', { operations: manifest.pages.map(page => ({ name: 'surface.configure', input: {
      target: page.target, settings: { background: { mode: 'inherit' } },
    } })) }, 'transparent-slides');
    const listed = (await call('project.list', { limit: 200 })).data.files;
    for (const required of ['theme.css', 'global/underlay.json', 'global/overlay.json']) {
      assert(listed.some(file => file.path === required), `Missing official placement ${required}`);
    }
    await call('project.apply', { path: 'theme.css', from: theme }, 'offline-fonts');

    const items = selected.map(({ key, index, chapter, depthLabel, nextLabel }, offset) => ({ id: pageMap.get(key).surfaceId,
      index, chapter, depthLabel, nextLabel: values.samples ? ['观察海洋雪 →', '热液档案 →', ''][offset] : nextLabel }));
    const locationMap = Object.fromEntries(items.map(item => [item.id, item.index]));
    manifest.navItems = items;
    const stage = { x: 0, y: 0, ...canvas, label: '深蓝水体 · 持续空间与观测' };
    manifest.globals.push(await insertSource(call, 'global/underlay.json', 'stage-world', stage,
      buildStageHTML(), buildStageEnhancement({ locationMap }), { pointerEvents: 'none' }));
    manifest.globals.push(await insertSource(call, 'global/overlay.json', 'stage-nav',
      { x: 0, y: 812, width: 1600, height: 88, label: '下潜航线 · 正式导航' }, buildNavigationHTML(items)));

    const links = [];
    for (const scene of selected) {
      const page = pageMap.get(scene.key);
      await paint(call, page, scene.objects, page.target, null, links);
      for (const state of scene.states ?? []) {
        const result = await call('presentation.update', { target: page.target, action: 'add', title: state.name }, `${page.key}-${state.key}`);
        page.states[state.key] = result.states[0];
      }
      for (const state of scene.states ?? []) await paint(call, page, state.objects, page.states[state.key].target, state.key, links);
      if (scene.initial) {
        const state = page.states[scene.initial].stateId;
        await call('presentation.update', { target: page.target, action: 'set-initial', state });
        await call('presentation.update', { target: page.target, action: 'set-thumbnail', state });
      }
      await saveManifest();
      console.log('PAINTED', scene.name);
    }

    const operations = links.map(({ page, source, nodeId }) => {
      const state = page.states[source.to.slice(1)];
      assert(state && source.to.startsWith('#'), `Unknown state ${source.to}`);
      return { name: 'interaction.update', input: { target: page.target, change: { kind: 'add', rule: { name: source.label,
        enabled: true, trigger: { type: 'node.click', nodeId }, conditions: [],
        actions: [{ start: 'after-previous', delayMs: 0, action: { type: 'presentation.set', stateId: state.stateId } }],
      } } } };
    });
    if (operations.length) await call('batch', { operations }, 'named-evidence-feedback');

    manifest.saved = (await call('file.save', { target: created.target })).data;
    assert.equal(manifest.saved.dirty, false);
    manifest.exports = {};
    for (const [key, format, filename] of [
      ['offline', 'html-offline', caseName + '.html'], ['web', 'web-package', caseName + '-网页包.zip'],
    ]) {
      manifest.exports[key] = (await call('document.export', { target: created.target, format, destination: filename })).data;
      assert.equal(manifest.exports[key].status, 'written');
      assert.equal(manifest.exports[key].exportedRevision, manifest.saved.savedRevision);
      await saveManifest();
    }
  });

  const delivery = path.join(out, 'delivery');
  await mkdir(delivery, { recursive: true });
  manifest.artifacts = {};
  const sources = { glx: manifest.saved.path, offline: manifest.exports.offline.path, web: manifest.exports.web.path };
  for (const [kind, source] of Object.entries(sources)) {
    const destination = path.join(delivery, path.basename(source));
    await copyFile(source, destination, constants.COPYFILE_EXCL);
    manifest.artifacts[kind] = { path: destination, bytes: (await stat(destination)).size };
  }
  manifest.fontLicense = path.join(delivery, 'Noto-OFL.txt');
  await copyFile(path.join(mediaRoot, 'Noto-OFL.txt'), manifest.fontLicense, constants.COPYFILE_EXCL);
  await saveManifest();
  await copyFile(path.join(workspace, 'manifest.json'), path.join(out, 'manifest.json'), constants.COPYFILE_EXCL);
  console.log('DELIVERY', path.join(out, 'manifest.json'));
} catch (error) {
  manifest.error = String(error);
  await saveManifest();
  throw error;
}
