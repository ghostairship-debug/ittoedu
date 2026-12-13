import assert from 'node:assert/strict';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withOfficialHost } from '../../../earthrise/src/gateway.mjs';

const [stagePath, workspacePath] = process.argv.slice(2);
if (!stagePath || !workspacePath) {
  throw new Error('Usage: node assemble.mjs <render-stage.html> <new-delivery-directory>');
}

const workspace = path.resolve(workspacePath);
const evidence = path.join(workspace, '.assembly-evidence');
const inputFolder = path.join(workspace, '.assembly-input');
const port = Number(process.env.GUOLING_OPTICS_GATEWAY_PORT || 45354);
const title = '玻璃里的闪电';
const filename = `${title}·正式版`;
const designSize = { width: 1600, height: 900 };
const background = '#0a1118';
const ink = '#f0f6f2';
const muted = '#adc5cb';
const mint = '#8be0d2';
const amber = '#ffcc88';
const typeface = 'Microsoft YaHei, PingFang SC, Noto Sans CJK SC, sans-serif';

function region(x, y, width, height) {
  return { width, height, transform: [1, 0, 0, 1, x, y] };
}

async function adoptFile(sourcePath, name) {
  const destination = path.join(inputFolder, name);
  if (path.resolve(sourcePath) !== destination) await copyFile(sourcePath, destination);
  return destination;
}

async function insertSource(call, slide, file, label, placement) {
  const { data } = await call('project.apply', { path: slide.path, from: file, intent: 'insert', region: placement });
  assert.equal(data.insertedIds.length, 1, 'Expected one editable Source frame');
  const { data: children } = await call('listChildren', { target: slide.target, limit: 30 });
  assert.equal(children.length, 1, 'Insert the Source onto an empty authoring surface');
  await call('object.update', { target: children[0].target, properties: { label } });
  return data.files;
}

function addText(call, slide, text, x, y, width, height, fontSize, appearance = {}, destination) {
  return call('object.insert', {
    target: slide.target, kind: 'text', text, label: text, x, y, width, height,
    appearance: { fontFamily: typeface, fontSize, color: ink, lineHeight: 1.24, ...appearance },
    ...(destination ? { click: { action: 'location-go', value: destination.target } } : {}),
  });
}

function divider(call, slide, x, y, width) {
  return call('object.insert', {
    target: slide.target, kind: 'shape', shapeType: 'rectangle', x, y, width, height: 1,
    appearance: { fillColor: '#2e4953', fillOpacity: 1, borderWidth: 0 },
  });
}

async function paintFieldnotes(call, fieldnotes, stage, fibrePath) {
  const files = await insertSource(call, fieldnotes, fibrePath, '光纤剖面动画 · HTML Source', region(72, 243, 1456, 392));
  await addText(call, fieldnotes, '尾声 / 从实验台到光纤', 88, 49, 600, 38, 21, { color: mint });
  await addText(call, fieldnotes, '光怎样走得更远', 86, 90, 1440, 90, 68, { bold: true, lineHeight: 1.1 });
  await addText(call, fieldnotes, '你刚才在玻璃里留住光的办法，也用在了很细的光纤里。', 90, 193, 1380, 47, 28, { color: muted });
  await addText(call, fieldnotes, '折射率较低的包层', 117, 274, 214, 34, 20, { color: muted, align: 'right' });
  await addText(call, fieldnotes, '折射率较高的纤芯', 1126, 562, 300, 34, 20, { color: muted });
  await divider(call, fieldnotes, 89, 648, 1423);
  await addText(call, fieldnotes, '长边把光留住', 88, 677, 580, 48, 28, { color: mint, bold: true });
  await addText(call, fieldnotes, '在纤芯与包层的界面，入射角从法线量起。\n入射角超过临界角时，光仍留在纤芯内。',
    89, 731, 690, 76, 23, { color: muted, lineHeight: 1.45 });
  await addText(call, fieldnotes, '半透片把光分开', 816, 677, 550, 48, 28, { color: amber, bold: true });
  await addText(call, fieldnotes, '一束光可以同时照亮两个目标。作品按等分模拟，\n真实分光比例取决于镀膜和入射条件。',
    818, 731, 694, 76, 23, { color: muted, lineHeight: 1.45 });
  await addText(call, fieldnotes, '←  返回底片', 1273, 824, 238, 50, 23, {
    align: 'center', verticalAlign: 'middle', color: amber, backgroundColor: '#2e271f',
    backgroundOpacity: 1, borderColor: '#7e6443', borderOpacity: 1, borderWidth: 1, padding: 4,
  }, stage);
  return files;
}

await mkdir(inputFolder, { recursive: true });
const [prologueInput, stageInput, fibreInput] = await Promise.all([
  adoptFile(path.join(import.meta.dirname, 'prologue.html'), 'prologue.html'),
  adoptFile(stagePath, 'optical-stage.html'),
  adoptFile(path.join(import.meta.dirname, 'fieldnotes-fibre.html'), 'fieldnotes-fibre.html'),
]);

await withOfficialHost({ workspace, evidence, port }, async call => {
  const { data: created } = await call('file.create', { name: `${filename}.glx`, kind: 'course-v10' });
  const document = created.target;
  const prologue = (await call('project.apply', {
    path: created.course.surfaces[0].path, intent: 'surface.title', title,
  })).data.targets[0];
  const [stage, fieldnotes] = (await call('project.apply', {
    path: 'pages', intent: 'surface.add', pages: [
      { kind: 'slide', title: '玻璃与暗房' },
      { kind: 'slide', title: '光怎样走得更远' },
    ],
  })).data.targets;
  const slides = [prologue, stage, fieldnotes];
  await call('course.configure', { target: document, settings: {
    title, background: { color: background },
    playback: { controls: 'none', keyboardNavigation: false, hostNavigation: 'intentionally-hidden' },
  } });
  await call('surface.configure', { target: prologue.target, settings: { resize: {
    designSize, mode: 'preserve', surfaceIds: slides.map(slide => slide.surfaceId),
  } } });
  const wholeSlide = region(0, 0, designSize.width, designSize.height);
  const prologueFiles = await insertSource(call, prologue, prologueInput, '开场摄影与入场控制 · HTML Source', wholeSlide);
  const stageFiles = await insertSource(call, stage, stageInput, '玻璃、折射、分光和暗房 · HTML Source', wholeSlide);
  const fieldnotesFiles = await paintFieldnotes(call, fieldnotes, stage, fibreInput);

  const saved = await call('file.save', { target: document });
  assert.equal(saved.data.dirty, false);
  await call('document.export', { target: document, format: 'html-offline', destination: `${filename}.html` });
  const result = {
    glx: path.join(workspace, `${filename}.glx`), html: path.join(workspace, `${filename}.html`),
    slides: slides.map(({ surfaceId, path }) => ({ surfaceId, path })),
    prologueFiles, stageFiles, fieldnotesFiles, savedRevision: saved.data.savedRevision,
  };
  await writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2));
  console.log('GLX:', result.glx);
  console.log('HTML:', result.html);
});
