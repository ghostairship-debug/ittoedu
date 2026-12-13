import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { restoreSerializedResourcePool } from '../../../../../src/shared/serializedResourcePool.ts';
import { canvas, projectTitle, scenes } from './scenes.mjs';
import { HOTSPOT_CSS, NAVIGATION_CSS, hotspotMarkup, navigationMarkup } from './controls.mjs';

const [destination, guolingManifest] = process.argv.slice(2);
assert(destination && guolingManifest && process.argv.length === 4, 'Usage: node direct-html.mjs <direct-samples.html> <Guoling-samples-manifest.json>');
const output = path.resolve(destination);
const sampleNumbers = [5, 10, 14];
const match = JSON.parse(await readFile(path.resolve(guolingManifest), 'utf8'));
assert.equal(match.sample, true, 'Match the independently assembled Guoling sample, not the whole work');
assert.deepEqual(match.navItems.map(({ index }) => index), sampleNumbers);
const guolingHtml = match.artifacts.offline.path;
const official = await readFile(guolingHtml, 'utf8');
const stageReceipts = (await readdir(match.evidence)).filter(file => /-stage-world-(?:source|enhance)\.json$/.test(file));
assert.equal(stageReceipts.length, 1, 'Find the one authored stage Source in the sample assembly receipt');
const stageReceipt = JSON.parse(await readFile(path.join(match.evidence, stageReceipts[0]), 'utf8'));
const authoredStage = stageReceipt.input.content;
const adapterStart = authoredStage.indexOf('\nconst locations =');
assert(authoredStage.startsWith('const mountStage = ') && adapterStart > 0, 'The stage Source must expose an independent painter');
const painter = authoredStage.slice(0, adapterStart);
const selectedScenes = sampleNumbers.map(index => ({ ...scenes[index - 1], index, id: String(index) }));
const navigationItems = match.navItems.map(({ index, chapter, depthLabel, nextLabel }) => ({ id: String(index), index, chapter, depthLabel, nextLabel }));

function escapeText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function scriptData(id) {
  const start = official.indexOf(`<script id="${id}"`);
  return start < 0 ? undefined : JSON.parse(official.slice(official.indexOf('>', start) + 1, official.indexOf('</script>', start)));
}

const compiled = restoreSerializedResourcePool(scriptData('course-data'), scriptData('course-resource-pool'));
assert.equal(compiled.format, 'compiled-course-v2');
const publishedAssets = Object.values(compiled.course.assets);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function inlineAsset(asset, file) {
  assert(asset.url.startsWith('data:'), 'Guoling sample must include the offline asset byte stream');
  const bytes = Buffer.from(asset.url.slice(asset.url.indexOf(',') + 1), 'base64');
  return { file, byteLength: bytes.length, sha256: hash(bytes), url: asset.url };
}

const fontFiles = match.fonts;
const publishedFonts = publishedAssets.filter(asset => asset.mimeType === 'font/ttf').map(asset => inlineAsset(asset));
const assets = await Promise.all(fontFiles.map(async font => {
  const identity = hash(await readFile(font.path));
  const published = publishedFonts.find(asset => asset.sha256 === identity);
  assert(published, 'Guoling sample does not contain the matching offline font ' + font.path);
  return { ...published, file: path.basename(font.path) };
}));
const fontStyles = fontFiles.map((font, index) => `@font-face{font-family:'${font.family}';font-style:normal;font-weight:${font.weight};font-display:block;src:url(${assets[index].url}) format('truetype')}`).join('\n');
const photoAssets = publishedAssets.filter(asset => asset.mimeType.startsWith('image/'));
assert.equal(photoAssets.length, 1, 'Both samples must contain the exact same media set');
const [photo] = photoAssets;
assert(photo.filename.startsWith(path.parse(match.inputs.vent).name + '.'), 'The only visual asset must be the vent archive photo');
const ventPhoto = inlineAsset(photo, photo.filename);
assets.push(ventPhoto);

function renderObject(object) {
  const frame = `position:absolute;left:${object.x}px;top:${object.y}px;width:${object.width}px;height:${object.height}px`;
  if (object.type === 'hotspot') return `<div data-direct-hotspot="${escapeText(object.key)}" style="${frame}">${hotspotMarkup(object.key)}</div>`;
  if (object.type === 'shape') return `<div aria-hidden="true" style="${frame};background:${escapeText(object.fill)};opacity:${object.opacity ?? 1}"></div>`;
  if (object.type === 'image') {
    assert.equal(object.key, 'vent', 'Account for each sample photo in the direct comparison');
    return `<img alt="${escapeText(object.label)}" style="${frame};object-fit:${escapeText(object.fit)}" src="${ventPhoto.url}">`;
  }
  assert.equal(object.type, 'text', 'Account for every sample object in the direct comparison');
  const appearance = object.appearance;
  const style = [frame, `font-family:'${appearance.fontFamily}'`, `font-size:${appearance.fontSize}px`,
    `font-weight:${appearance.bold ? 700 : 500}`, `line-height:${appearance.lineHeight}`, `color:${appearance.color}`,
    `text-align:${appearance.align ?? 'left'}`, `letter-spacing:${appearance.letterSpacing ?? 0}px`,
  ].join(';');
  return `<div class="blue-native-text" style="${escapeText(style)}">${escapeText(object.text)}</div>`;
}

const pages = selectedScenes.map((scene, index) => `<section data-direct-scene="${scene.id}" aria-label="${escapeText(scene.name)}"${index > 0 ? ' hidden' : ''}>${scene.objects.map(renderObject).join('\n')}</section>`).join('\n');

// Browser runtime only. There is no editor, document world, resource protocol,
// projection, or synthetic course-player instance in this control artifact.
// Use the exact painter submitted to the sample assembly even if a later
// full-work edit changed the current authoring file. Omit the Guoling adapter.
const directScript = `
${painter}
import { mountHotspot, mountNavigation } from './controls.mjs';
const routes = ${JSON.stringify(navigationItems)};
const sections = new Map([...document.querySelectorAll('[data-direct-scene]')].map(section => [section.dataset.directScene, section]));
const stageCanvas = document.querySelector('canvas');
const artboard = document.querySelector('main');
const stage = mountStage(stageCanvas, {
  initialScene: Number(routes[0].id),
  reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
  onDraw: facts => window.__blueBenchmarkDraw?.(facts),
});
window.__blueStage = stage;
const selected = new Set();
let location = routes[0].id;
function choose(id) {
  if (location === id || !sections.has(id)) return;
  sections.get(location).hidden = true;
  sections.get(id).hidden = false;
  location = id;
  stage.setScene(Number(id));
  for (const listener of selected) listener();
}
const port = {
  readLocation: () => location,
  subscribe(listener) { selected.add(listener); return () => selected.delete(listener); },
  bindControl(button, action) {
    const invoke = () => {
      if (action.type === 'scene.go') choose(action.sceneId);
      if (action.type === 'player.fullscreen.toggle') {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen();
      }
    };
    button.addEventListener('click', invoke);
    return () => button.removeEventListener('click', invoke);
  },
};
const cleanups = [];
const instrumentListeners = new Set();
const instrument = {
  read: () => stage.controlFacts(),
  subscribe(listener) { instrumentListeners.add(listener); return () => instrumentListeners.delete(listener); },
};
function dispatch(action) {
  const facts = stage.action(action);
  if (facts && action.type.startsWith('snow.')) for (const listener of instrumentListeners) listener(facts);
}
for (const hotspot of document.querySelectorAll('[data-direct-hotspot]')) {
  cleanups.push(mountHotspot(hotspot, hotspot.dataset.directHotspot, dispatch, instrument));
}
cleanups.push(mountNavigation(document, routes, port));
function resize() {
  const scale = Math.min(innerWidth / ${canvas.width}, innerHeight / ${canvas.height});
  artboard.style.transform = 'translate(-50%, -50%) scale(' + scale + ')';
  stage.resize();
}
addEventListener('resize', resize);
addEventListener('keydown', event => {
  if (event.defaultPrevented || /INPUT|BUTTON|SELECT|TEXTAREA/.test(event.target.tagName)) return;
  if (!['ArrowRight', 'ArrowLeft'].includes(event.key)) return;
  const position = routes.findIndex(route => route.id === location);
  const next = event.key === 'ArrowRight' ? position + 1 : position - 1;
  if (!routes[next]) return;
  event.preventDefault();
  choose(routes[next].id);
});
addEventListener('pagehide', () => {
  for (const cleanup of cleanups) cleanup();
  stage.dispose();
}, { once: true });
stage.setScene(Number(location));
resize();
`;

const { outputFiles } = await build({
  stdin: { contents: directScript, resolveDir: import.meta.dirname },
  bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022', legalComments: 'none',
});
const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeText(projectTitle)} · 独立三幕性能对照</title>
<style>
${fontStyles}
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#03111c;color-scheme:dark}
main{position:absolute;left:50%;top:50%;width:${canvas.width}px;height:${canvas.height}px;overflow:hidden;isolation:isolate}
canvas[data-blue-world]{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
section{position:absolute;inset:0}.blue-native-text{white-space:pre-wrap;overflow-wrap:break-word}
#blue-direct-nav{position:absolute;left:0;right:0;top:812px;height:88px}
${HOTSPOT_CSS}
${NAVIGATION_CSS}
</style>
<body><main><canvas data-blue-world aria-hidden="true"></canvas>${pages}<div id="blue-direct-nav">${navigationMarkup(navigationItems)}</div></main>
<script>${outputFiles[0].text.replace(/<\/script/g, '<\\/script')}</script></body></html>`;

await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, html);
await writeFile(output + '.assets.json', JSON.stringify({
  guolingAssemblyManifest: path.resolve(guolingManifest),
  guolingOfflineArtifact: guolingHtml,
  guolingOfflineSha256: hash(official),
  painterSha256: hash(painter),
  scenes: selectedScenes.map(({ index, name }) => ({ index, name })),
  navigation: navigationItems.map(({ index, nextLabel }, position) => ({
    index, nextLabel: position === navigationItems.length - 1 ? '回到起点 ↺' : nextLabel,
  })),
  assets: assets.map(({ url, ...asset }) => asset),
}, null, 2) + '\n');
console.log(output);
