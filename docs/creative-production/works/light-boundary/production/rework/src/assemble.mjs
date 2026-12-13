import assert from 'node:assert/strict';
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withOfficialHost } from '../../../../earthrise/src/gateway.mjs';

const [stagePath, workspacePath] = process.argv.slice(2);
if (!stagePath || !workspacePath) {
  throw new Error('Usage: node assemble.mjs <render-stage.html> <new-delivery-directory>');
}

const workspace = path.resolve(workspacePath);
const evidence = path.join(workspace, '.assembly-evidence');
const inputFolder = path.join(workspace, '.assembly-input');
const filename = '玻璃里的闪电·光印版';
const title = '玻璃里的闪电';
const glx = path.join(workspace, filename + '.glx');
const html = path.join(workspace, filename + '.html');
const port = Number(process.env.GUOLING_PRINT_GATEWAY_PORT || 45356);
const designSize = { width: 1600, height: 900 };
const paper = '#F4F1E9';
const ink = '#22212A';
const secondary = '#524D53';
const sans = 'Noto Sans SC, Microsoft YaHei, PingFang SC, sans-serif';
const serif = 'Noto Serif SC, Songti SC, SimSun, serif';

function region(x, y, width, height) {
  return { width, height, transform: [1, 0, 0, 1, x, y] };
}

async function ensureFree(target) {
  try {
    await stat(target);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('交付文件已存在，请另选一个输出目录。' + target);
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
  const inserted = children.filter(child => child.label === '源程序');
  assert.equal(inserted.length, 1, 'Expected one unnamed Source after adoption');
  await call('object.update', { target: inserted[0].target, properties: { label } });
  return data.files;
}

function addText(call, slide, text, placement, appearance) {
  return call('object.insert', {
    target: slide.target, kind: 'text', text, label: text, ...placement,
    appearance: { fontFamily: sans, fontSize: 24, color: ink, lineHeight: 1.24, ...appearance },
  });
}

async function paintFibre(call, fibre, stage, fibrePath) {
  const files = await insertSource(call, fibre, fibrePath, '光纤剖面 · 可编辑 Canvas Source', region(88, 299, 1424, 354));
  await addText(call, fibre, '光怎样走得更远', { x: 96, y: 91, width: 1280, height: 110 }, {
    fontFamily: serif, fontSize: 76, lineHeight: 1.13,
  });
  await addText(call, fibre, '玻璃的边界让光折回。光纤把这条边界绕成一根细长的管。', {
    x: 103, y: 212, width: 1360, height: 57,
  }, { color: secondary, fontSize: 27 });
  await addText(call, fibre, '折射率较低的包层', { x: 196, y: 328, width: 188, height: 30 }, {
    color: secondary, fontSize: 20, align: 'right',
  });
  await addText(call, fibre, '折射率较高的纤芯', { x: 1212, y: 617, width: 265, height: 31 }, {
    color: secondary, fontSize: 20,
  });
  await addText(call, fibre, '光从纤芯射向包层。入射角从法线量起，超过临界角时，光全反射回纤芯。', {
    x: 104, y: 708, width: 1350, height: 56,
  }, { color: secondary, fontSize: 23 });
  const returnInput = path.join(inputFolder, 'return-to-print.html');
  await writeFile(returnInput, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>回到我的印样</title><style>
    html,body{margin:0;width:100%;height:100%;background:transparent}
    button{height:100%;display:inline-flex;align-items:center;gap:10px;border:0;background:transparent;color:#303eaa;cursor:pointer;font:500 24px "Noto Sans SC","Microsoft YaHei",sans-serif;padding:0 6px}
    button span:last-child{text-decoration:underline;text-underline-offset:5px;text-decoration-thickness:1px}
    button:hover{color:#19277f}
    button:focus-visible{outline:2px solid #3642c0;outline-offset:-2px}
  </style><button type="button"><span aria-hidden="true">←</span><span>回到我的印样</span></button><script>
    window.courseNavigationReady?.then(nav=>nav.bindControl(document.querySelector('button'),{type:'scene.go',sceneId:${JSON.stringify(stage.surfaceId)}}));
  </script></html>`, 'utf8');
  const returnFiles = await insertSource(call, fibre, returnInput, '回到我的印样 · 可键盘操作', region(95, 794, 258, 54));
  return [...files, ...returnFiles];
}

await Promise.all([ensureFree(glx), ensureFree(html)]);
await mkdir(inputFolder, { recursive: true });
const [openingInput, stageInput, fibreInput] = await Promise.all([
  adoptFile(path.join(import.meta.dirname, 'opening.html'), 'opening.html'),
  adoptFile(stagePath, 'print-stage.html'),
  adoptFile(path.join(import.meta.dirname, 'fibre.html'), 'fibre.html'),
]);

await withOfficialHost({ workspace, evidence, port }, async call => {
  const { data: created } = await call('file.create', { name: filename + '.glx', kind: 'course-v10' });
  const document = created.target;
  const opening = (await call('project.apply', {
    path: created.course.surfaces[0].path, intent: 'surface.title', title,
  })).data.targets[0];
  const [stage, fibre] = (await call('project.apply', {
    path: 'pages', intent: 'surface.add', pages: [
      { kind: 'slide', title: '光印工作间' },
      { kind: 'slide', title: '光怎样走得更远' },
    ],
  })).data.targets;
  const slides = [opening, stage, fibre];
  await call('course.configure', { target: document, settings: {
    title, background: { color: paper },
    playback: { controls: 'none', keyboardNavigation: false, hostNavigation: 'intentionally-hidden' },
  } });
  await call('surface.configure', { target: opening.target, settings: { resize: {
    designSize, mode: 'preserve', surfaceIds: slides.map(slide => slide.surfaceId),
  } } });
  const wholeSlide = region(0, 0, designSize.width, designSize.height);
  const openingFiles = await insertSource(call, opening, openingInput, '片头 · 缺角片与起始光束', wholeSlide);
  const stageFiles = await insertSource(call, stage, stageInput, '光印工作间 · 实时光路与个人印样', wholeSlide);
  const fibreFiles = await paintFibre(call, fibre, stage, fibreInput);

  const saved = await call('file.save', { target: document });
  assert.equal(saved.data.dirty, false);
  await call('document.export', { target: document, format: 'html-offline', destination: filename + '.html' });
  const result = {
    glx, html, slides: slides.map(({ surfaceId, path }) => ({ surfaceId, path })),
    openingFiles, stageFiles, fibreFiles, savedRevision: saved.data.savedRevision,
  };
  await writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2));
  console.log('GLX:', result.glx);
  console.log('HTML:', result.html);
});
