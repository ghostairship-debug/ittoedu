import assert from 'node:assert/strict';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withOfficialHost } from '../../earthrise/src/gateway.mjs';

const [stagePath, workspacePath] = process.argv.slice(2);
if (!stagePath || !workspacePath) {
  throw new Error('Usage: node assemble.mjs <stage.html> <workspace-dir>');
}

const workspace = path.resolve(workspacePath);
const evidence = path.join(workspace, '.assembly-evidence');
const inputFolder = path.join(workspace, '.assembly-input');
const port = Number(process.env.GUOLING_OPTICS_GATEWAY_PORT || 45334);
const title = '玻璃里的闪电';
const glxName = `${title}.glx`;
const htmlName = `${title}.html`;
const designSize = { width: 1600, height: 900 };
const frame = { ...designSize, transform: [1, 0, 0, 1, 0, 0] };
const background = '#0b1115';
const ink = '#ecf7fa';
const dim = '#a4bbc8';
const cyan = '#8fe3d7';
const orange = '#ffcb87';
const font = 'Microsoft YaHei, PingFang SC, Noto Sans CJK SC, sans-serif';

async function insertSource(call, slide, from, label) {
  const { data } = await call('project.apply', { path: slide.path, from, intent: 'insert', region: frame });
  assert.equal(data.insertedIds.length, 1, 'The single-file program should have one formal frame');
  const { data: children } = await call('listChildren', { target: slide.target, limit: 30 });
  assert.equal(children.length, 1, 'The program slide should have one authoring object');
  await call('object.update', { target: children[0].target, properties: { label } });
  return data.files;
}

function insertText(call, slide, text, x, y, width, height, fontSize, appearance = {}, destination) {
  return call('object.insert', {
    target: slide.target, kind: 'text', text, label: text, x, y, width, height,
    appearance: { fontFamily: font, fontSize, color: ink, lineHeight: 1.2, ...appearance },
    ...(destination ? { click: { action: 'location-go', value: destination.target } } : {}),
  });
}

function rectangle(call, slide, x, y, width, height, color) {
  return call('object.insert', {
    target: slide.target, kind: 'shape', shapeType: 'rectangle', x, y, width, height,
    appearance: { fillColor: color, fillOpacity: 1, borderWidth: 0 },
  });
}

function button(call, slide, label, destination, x, y, width) {
  return insertText(call, slide, label, x, y, width, 68, 24, {
    color: background, bold: true, align: 'center', verticalAlign: 'middle',
    backgroundColor: orange, backgroundOpacity: 1, borderWidth: 0, padding: 5,
  }, destination);
}

async function paintIntro(call, intro, stage, cover) {
  await call('media.insert', { target: intro.target, source: cover, fit: 'cover',
    frame: { width: 930, height: 678.35, transform: [1, 0, 0, 1, 624, 82] },
  });
  await insertText(call, intro, '玻璃里的\n闪电', 87, 194, 620, 304, 116, { bold: true, lineHeight: 1.08 });
  await insertText(call, intro, '把光困在玻璃里，再把它送到感光片。', 94, 548, 650, 84, 29, { color: dim });
  await button(call, intro, '打开实验  →', stage, 94, 730, 252);
}

async function paintOutro(call, outro, stage) {
  await insertText(call, outro, '回到这条界面', 91, 102, 1414, 110, 74, { bold: true });
  await insertText(call, outro, '入射角从法线量起。当光由玻璃射向折射率较小的介质时：',
    94, 235, 1395, 58, 28, { color: dim });
  const states = [
    ['小于临界角', '部分光折射出去，部分光反射回玻璃。', cyan],
    ['等于临界角', '折射角达到 90°，折射方向沿着界面。', ink],
    ['大于临界角', '光全部反射回玻璃，形成全反射。', orange],
  ];
  for (const [index, [heading, detail, accent]] of states.entries()) {
    const y = 323 + index * 94;
    await rectangle(call, outro, 94, y, 1411, 1, '#33444a');
    await insertText(call, outro, heading, 94, y + 22, 325, 58, 34, { color: accent, bold: true });
    await insertText(call, outro, detail, 487, y + 23, 1000, 57, 29, { color: ink });
  }
  await rectangle(call, outro, 94, 605, 1411, 1, '#33444a');
  await insertText(call, outro, '折射液的折射率比空气大，临界角随之增大，原先被全反射的光可能漏出去。',
    94, 650, 1380, 73, 27, { color: dim });
  await button(call, outro, '←  返回实验', stage, 94, 770, 252);
}

await mkdir(inputFolder, { recursive: true });
const stageInput = path.join(inputFolder, 'stage.html');
const cover = path.join(inputFolder, 'cover-art.jpg');
if (path.resolve(stagePath) !== stageInput) await copyFile(stagePath, stageInput);
await copyFile(path.join(import.meta.dirname, 'cover-art.jpg'), cover);

await withOfficialHost({ workspace, evidence, port }, async call => {
  const { data: created } = await call('file.create', { name: glxName, kind: 'course-v10' });
  const document = created.target;
  const intro = (await call('project.apply', {
    path: created.course.surfaces[0].path, intent: 'surface.title', title: title,
  })).data.targets[0];
  const [stage, outro] = (await call('project.apply', { path: 'pages', intent: 'surface.add', pages: [
    { kind: 'slide', title: '实时光学现场' }, { kind: 'slide', title: '回到这条界面' },
  ] })).data.targets;
  const slides = [intro, stage, outro];
  await call('course.configure', { target: document, settings: {
    title, background: { color: background },
    playback: { controls: 'none', keyboardNavigation: false, hostNavigation: 'intentionally-hidden' },
  } });
  await call('surface.configure', { target: intro.target, settings: { resize: {
    designSize, mode: 'preserve', surfaceIds: slides.map(slide => slide.surfaceId),
  } } });
  await paintIntro(call, intro, stage, cover);
  const stageFiles = await insertSource(call, stage, stageInput, '实时折射与全反射 · HTML Source');
  await paintOutro(call, outro, stage);

  const saved = await call('file.save', { target: document });
  assert.equal(saved.data.dirty, false);
  await call('document.export', { target: document, format: 'html-offline', destination: htmlName });
  const result = { glx: path.join(workspace, glxName), html: path.join(workspace, htmlName),
    slides: slides.map(({ surfaceId, path }) => ({ surfaceId, path })),
    stageFiles, savedRevision: saved.data.savedRevision };
  await writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2));
  console.log('GLX:', result.glx);
  console.log('HTML:', result.html);
});
