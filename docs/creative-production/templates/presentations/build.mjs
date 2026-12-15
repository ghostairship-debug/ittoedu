import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { withOfficialHost } from '../../works/blue-descent/src/gateway.mjs';
import { canvas, earthriseSlides, oceanSlides } from './scenes.mjs';

const out = path.resolve('output/commercial-works-20261121/讲演模板');
const buildRoot = path.join(process.env.AI_SCRATCH || out, 'build');
await mkdir(out, { recursive: true });
await mkdir(buildRoot, { recursive: true });
const workspace = await mkdtemp(path.join(buildRoot, 'session-'));
const evidence = path.join(workspace, '.evidence');
const media = path.join(workspace, 'media');
await mkdir(media);

const moon = path.resolve(import.meta.dirname, '../../works/earthrise/media');
const windowFrame = path.join(media, 'recon-window5-3541-framed.jpg');
const surround = await sharp(path.join(moon, 'recon-window5-border.png')).resize(1920, 1080).png().toBuffer();
await sharp(path.join(moon, 'recon-window5-3541.jpg')).resize(1920, 1080)
  .composite([{ input: surround }]).jpeg({ quality: 91 }).toFile(windowFrame);

const copied = new Map([[windowFrame, windowFrame]]);

async function localMedia(operation) {
  if (operation.name !== 'media.insert') return operation;
  const { source } = operation.input;
  if (!copied.has(source)) {
    const local = path.join(media, path.basename(source));
    await copyFile(source, local);
    copied.set(source, local);
  }
  return { ...operation, input: { ...operation.input, source: copied.get(source) } };
}

function button(label, x, theme, primary) {
  return { name: 'object.insert', input: { kind: 'text', label, text: label, x, y: 818, width: 168, height: 47,
    appearance: { fontFamily: 'Microsoft YaHei, sans-serif', fontSize: 20, color: primary ? theme.bg : theme.ink,
      backgroundColor: primary ? theme.accent : theme.bg, backgroundOpacity: 1, borderColor: theme.rule,
      borderOpacity: 1, borderWidth: 1, align: 'center', verticalAlign: 'middle', bold: primary, padding: 4 } } };
}

function move(direction) {
  const sign = direction === 'left' ? -1 : 1;
  return { effect: 'slide', direction, durationMs: 380, easing: 'cubic-bezier(.25,.68,.24,1)',
    outgoing: { keyframes: [{ transform: 'translateX(0)' }, { transform: `translateX(${sign * 100}%)` }] },
    incoming: { keyframes: [{ transform: `translateX(${-sign * 100}%)` }, { transform: 'translateX(0)' }] } };
}

async function build(call, { name, theme, slides }) {
  const documentName = `${name}.glx`;
  const html = `${name}.html`;
  const { data: created } = await call('file.create', { kind: 'course-v10', name: documentName });
  const first = (await call('project.apply', { path: created.course.surfaces[0].path,
    intent: 'surface.title', title: slides[0].name })).data.targets[0];
  const { data: additions } = await call('project.apply', { path: 'pages', intent: 'surface.add',
    pages: slides.slice(1).map(({ name: title }) => ({ kind: 'slide', title })) });
  const pages = [first, ...additions.targets];
  await call('course.configure', { target: created.target, settings: { title: name, background: { color: theme.bg },
    playback: { controls: 'none', keyboardNavigation: true, hostNavigation: 'intentionally-hidden' } } });
  await call('surface.configure', { target: first.target, settings: { resize: { designSize: canvas, mode: 'preserve',
    surfaceIds: pages.map(({ surfaceId }) => surfaceId) } } });
  for (const [index, page] of pages.entries()) {
    await call('surface.configure', { target: page.target, settings: { background: { color: theme.bg } } });
    const operations = await Promise.all(slides[index].operations.map(localMedia));
    const links = [
      ...(index > 0 ? [{ label: '← 上一段', x: 1170, page: index - 1 }] : []),
      index < slides.length - 1 ? { label: '下一段 →', x: 1352, page: index + 1 } : { label: '返回开场', x: 1352, page: 0 },
    ];
    const result = await call('batch', { target: page.target, operations: [
      ...operations, ...links.map((link) => button(link.label, link.x, theme, link.x === 1352)),
    ] }, 'native-objects');
    for (const [linkIndex, link] of links.entries()) {
      const nodeId = result.products?.find(({ operationIndex }) => operationIndex === operations.length + linkIndex)?.instanceId;
      assert(nodeId, `${name}/${slides[index].name}/${link.label}`);
      await call('interaction.update', { target: page.target, change: { kind: 'add', rule: {
        name: link.label, enabled: true, trigger: { type: 'node.click', nodeId }, conditions: [],
        actions: [{ start: 'after-previous', delayMs: 0, action: { type: 'scene.go', sceneId: pages[link.page].surfaceId,
          transition: move(link.page > index ? 'left' : 'right') } }],
      } } });
    }
  }
  const saved = await call('file.save', { target: created.target });
  assert.equal(saved.data.dirty, false);
  await call('document.export', { target: created.target, format: 'html-offline', destination: html });
  const viewed = await call('view.check', { target: first.target, viewport: { width: 1440, height: 810 }, purpose: 'required', steps: [
    { action: 'click', target: { label: '下一段 →' }, expect: { locationId: pages[1].surfaceId } },
    { action: 'click', target: { label: '下一段 →' }, expect: { locationId: pages[2].surfaceId } },
    { action: 'click', target: { label: '返回开场' }, expect: { locationId: first.surfaceId } },
  ] });
  for (const file of [documentName, html]) await copyFile(path.join(workspace, file), path.join(out, file));
  return { name, revision: saved.data.savedRevision, authorNavigation: viewed.data.check.status, evidence };
}

const results = await withOfficialHost({ workspace, evidence, port: 45514 }, async (call) => [
  await build(call, earthriseSlides(windowFrame)),
  await build(call, oceanSlides()),
]);
await writeFile(path.join(out, 'result.json'), JSON.stringify(results, null, 2) + '\n');
