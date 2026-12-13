import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { withOfficialHost } from '../src/gateway.mjs';
import { archiveFrame, canvas, files, projectTitle, scenes, sources } from './scenes.mjs';
import { buildWorldEnhancement, buildWorldHTML, buildWorldInputEnhancement, buildWorldInputHTML } from './world.mjs';
import {
  buildArchiveGateEnhancement, buildArchiveGateHTML,
  buildNavigationEnhancement, buildNavigationHTML, buildShutterEnhancement, buildShutterHTML,
  buildSourcesHTML, buildWidgetEnhancement, buildWidgetHTML,
} from './instruments.mjs';

const { values } = parseArgs({ options: { sample: { type: 'boolean' }, out: { type: 'string' }, port: { type: 'string' } } });
const edition = values.sample ? '深蓝之下·潜航讲台样片' : '深蓝之下·潜航讲台';
const out = path.resolve(values.out ?? `output/blue-slides-20261121/${values.sample ? 'sample' : 'final'}`);
const port = Number(values.port ?? (values.sample ? 45601 : 45602));
const selected = values.sample ? scenes.filter(scene => ['surface', 'fish', 'snow'].includes(scene.id)) : scenes;
const names = { surface:'水面', fish:'暮光', pressure:'压力', snow:'海洋雪', vent:'热液', smoker:'黑烟囱', worms:'管虫', crossota:'水母', rov:'潜器', evidence:'证据' };
const local = import.meta.dirname;
await mkdir(out, { recursive: true });
const run = await mkdtemp(path.join(out, 'assemble-'));
const workspace = path.join(run, 'workspace');
const evidence = path.join(run, 'host');
const inputs = path.join(workspace, 'inputs');
const mediaDirectory = path.join(inputs, 'media');
await mkdir(mediaDirectory, { recursive: true });

const manifest = { projectTitle, edition, run, workspace, evidence, canvas, sample: Boolean(values.sample), pages: [], globals: [] };
const save = () => writeFile(path.join(run, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
await save();
console.log('ASSEMBLY', run);

const assets = {};
const usesVent = selected.some(scene => scene.id === 'vent' || scene.id === 'smoker');
const usedNames = new Set(['hero', 'fish', ...(usesVent ? ['vent'] : []), ...selected.flatMap(scene => scene.objects.flatMap(object => object.media ? [object.media] : []))]);
for (const key of usedNames) {
  const source = path.resolve(local, files[key]);
  const target = path.join(mediaDirectory, path.basename(source));
  await copyFile(source, target);
  assets[key] = target;
}
// The shared instance persists while formal page targets change. Its local image
// sources are decoded once in its own frame, independent of page asset projection.
const worldAssets = {};
for (const [key, type] of [['hero','webp'],['fish','webp'],['vent','jpeg']]) {
  worldAssets[key] = assets[key] ? `data:image/${type};base64,${(await readFile(assets[key])).toString('base64')}` : '';
}

const textFiles = await Promise.all(['scenes.mjs','instruments.mjs','world.mjs'].map(name => readFile(path.join(local, name), 'utf8')));
const characters = [...new Set(textFiles.join('\n') + JSON.stringify(names))].join('');
const charactersPath = path.join(inputs, 'font-characters.txt');
await writeFile(charactersPath, characters);
const declarations = [];
for (const [variant, family] of [['sans', 'Blue Descent Sans'], ['serif','Blue Descent Serif']]) {
  const filename = `noto-${variant}-sc-500`;
  const source = path.join(local, '../media/tools/font-temp', `${filename}-full.ttf`);
  const subset = path.join(inputs, `${filename}.ttf`);
  execFileSync('python', ['-m','fontTools.subset', source, `--text-file=${charactersPath}`, `--output-file=${subset}`,
    '--layout-features=*','--name-IDs=*','--name-languages=*'], { windowsHide: true });
  declarations.push(`@font-face{font-family:'${family}';font-style:normal;font-weight:500;font-display:block;src:url(data:font/ttf;base64,${(await readFile(subset)).toString('base64')}) format('truetype');}`);
}
const theme = path.join(inputs, 'theme.css');
await writeFile(theme, declarations.join('\n') + '\n:root{color-scheme:dark}');

function frame({ x, y, width, height }) { return { width, height, transform: [1, 0, 0, 1, x, y] }; }

function native(object) {
  const { x, y, width, height, label, appearance } = object;
  const placement = { x, y, width, height, appearance };
  switch (object.kind) {
    case 'text': return { name: 'object.insert', input: { kind: 'text', text: object.text, label, ...placement } };
    case 'shape': return { name: 'object.insert', input: { kind: 'shape', shapeType: 'rectangle', label, ...placement } };
    case 'video':
    case 'image': return { name: 'media.insert', input: { source: assets[object.media], fit: object.fit, frame: frame(object) } };
    default: throw new Error(`Unknown slide object ${object.kind}`);
  }
}

async function insertSource(call, scope, filename, rectangle, label, html, implementation, style) {
  const sourcePath = path.join(inputs, filename + '.html');
  await writeFile(sourcePath, html, 'utf8');
  const inserted = (await call('project.apply', { path: scope, intent: 'insert', from: sourcePath, region: frame(rectangle) }, `${filename}-html`)).data;
  assert.equal(inserted.insertedIds.length, 1, `${filename} must stay one positioned Source`);
  const source = inserted.files.find(file => file.type === 'source' && !file.path.includes('.dependencies/'))?.path;
  if (implementation) {
    assert(source, `The ${filename} Source has no editable implementation`);
    await call('project.apply', { path: source, intent: 'content', content: implementation }, `${filename}-implementation`);
  }
  await call('object.update', { path: inserted.path, properties: { label, ...(style ? { style } : {}) } }, `${filename}-label`);
  return { id: inserted.insertedIds[0], path: inserted.path, source, label, rectangle };
}

const widgetFrames = {
  surface: { x: 884, y: 735, width: 505, height: 85 },
  fish: { x: 884, y: 507, width: 505, height: 300 },
  pressure: { x: 884, y: 526, width: 505, height: 189 },
  snow: { x: 884, y: 499, width: 505, height: 249 },
  vent: { x: 884, y: 503, width: 505, height: 229 },
  smoker: { x: 884, y: 614, width: 505, height: 136 },
  evidence: { x: 884, y: 458, width: 505, height: 247 },
  journal: { x: 57, y: 307, width: 713, height: 175 },
  plume: { x: archiveFrame.x + archiveFrame.width * 0.62 - 25,
    y: archiveFrame.y + archiveFrame.height * 0.36 - 25, width: 50, height: 50 },
};

try {
  await withOfficialHost({ workspace, evidence, port }, async call => {
    await call('tools.load', { names: ['project.list','project.apply','batch','object.update','object.insert','media.insert',
      'course.configure','surface.configure','document.export'] });
    const created = (await call('file.create', { kind: 'course-v10', name: edition + '.glx' })).data;
    manifest.documentTarget = created.target;
    const first = (await call('project.apply', { path: created.course.surfaces[0].path, intent: 'surface.title', title: selected[0].name })).data.targets[0];
    const added = (await call('project.apply', { path:'pages', intent:'surface.add', pages:selected.slice(1).map(scene => ({ kind:'slide', title:scene.name })) })).data.targets;
    manifest.pages = [first, ...added].map((target, index) => ({ ...target, key:selected[index].id, name:selected[index].name,
      title:selected[index].title, index:index + 1, objects:[], programs:[] }));
    assert.equal(manifest.pages.length, selected.length);

    await call('course.configure', { target:created.target, settings:{ title:projectTitle, background:{ color:'#0a191e' },
      playback:{ controls:'none', keyboardNavigation:true, hostNavigation:'intentionally-hidden' },
      designTokens:{ fonts:[{ id:'body',label:'正文与读数',fontFamily:'Blue Descent Sans' },{ id:'title',label:'章节主标题',fontFamily:'Blue Descent Serif' }],
        colors:[{ id:'paper',label:'正文',color:'#f2f0e6' },{ id:'ice',label:'水体观测',color:'#9fe1d3' }] },
    } });
    await call('surface.configure', { target:first.target, settings:{ resize:{ designSize:canvas, mode:'preserve',
      surfaceIds:manifest.pages.map(page => page.surfaceId), includeGlobal:true } } });
    await call('batch', { operations:manifest.pages.map(page => ({ name:'surface.configure', input:{ target:page.target, settings:{ background:{ mode:'inherit' } } } })) }, 'slide-backgrounds');
    await call('project.apply', { path:'theme.css', from:theme }, 'subsets');

    const oceanScenes = { surface:'surface',fish:'fish',pressure:'fish',snow:'snow',vent:'vent',smoker:'vent',worms:'vent',crossota:'evidence',rov:'evidence',evidence:'evidence' };
    const items = selected.map((scene,index) => ({ key:scene.id, id:manifest.pages[index].surfaceId, short:names[scene.id],
      title:scene.title, nextLabel:scene.nextLabel, scene:oceanScenes[scene.id], depth:scene.depth,
      ...(scene.id === 'smoker' ? { archive:'vent' } : {}), }));
    manifest.items = items;
    manifest.globals.push(await insertSource(call, 'global/underlay.json', 'continuous-dive', { x:0, y:0, width:820, height:790 },
      '全局观测窗 · 同一镜头、水体与物体', buildWorldHTML(worldAssets), buildWorldEnhancement({ items, localInputs:true }), { pointerEvents:'none' }));
    if (usesVent) manifest.globals.push(await insertSource(call, 'global/overlay.json', 'archive-camera-gate', archiveFrame,
      '档案中的光学快门', buildArchiveGateHTML(), buildArchiveGateEnhancement(), { pointerEvents:'none' }));
    manifest.globals.push(await insertSource(call, 'global/overlay.json', 'refraction-shutter', { x:820, y:0, width:620, height:824 },
      '阅读窗口折射遮光片', buildShutterHTML(), buildShutterEnhancement(), { pointerEvents:'none' }));
    manifest.globals.push(await insertSource(call, 'global/overlay.json', 'sound-input', { x:704,y:22,width:93,height:44 },
      '合成音景开关', buildWorldInputHTML('sound'), buildWorldInputEnhancement('sound')));
    manifest.globals.push(await insertSource(call, 'global/overlay.json', 'formal-route', { x:0, y:824, width:1440, height:76 },
      '下潜航线 · 正式场景导航', buildNavigationHTML(items), buildNavigationEnhancement(items)));
    await save();

    for (const [index, scene] of selected.entries()) {
      const page = manifest.pages[index];
      const applied = await call('batch', { target:page.target, operations:scene.objects.map(native) }, `${scene.id}-native-objects`);
      for (const [operationIndex, object] of scene.objects.entries()) {
        const product = applied.products?.find(result => result.operationIndex === operationIndex);
        assert(product?.instanceId, `Missing formal object ${scene.id}/${object.label}`);
        page.objects.push({ source:object, ...product });
        if (object.kind === 'video' || object.kind === 'image') await call('object.update', { target:product.target, properties:{ label:object.label,
          ...(object.kind === 'video' ? { data:{ title:object.label, autoplay:false, muted:true, loop:false, showControls:true, clickToToggle:true } } : {}),
        } }, `${scene.id}-archive-${operationIndex}`);
      }
      const instruments = scene.widget in widgetFrames ? [scene.widget] : [];
      if (scene.id === 'smoker') instruments.push('plume');
      if (scene.id === 'evidence') instruments.push('journal');
      for (const widget of instruments) {
        page.programs.push({ key:widget, ...await insertSource(call, page.path, `${scene.id}-${widget}`, widgetFrames[widget], `本页观测操作 · ${widget}`,
          buildWidgetHTML(widget), buildWidgetEnhancement(widget)) });
      }
      if (scene.id === 'fish' || scene.id === 'snow') {
        const region = scene.id === 'fish' ? { x:57,y:205,width:706,height:351 } : { x:0,y:92,width:820,height:646 };
        page.programs.push({ key:`${scene.id}-viewport`, ...await insertSource(call, page.path, `${scene.id}-viewport-input`, region,
          `${scene.id === 'fish' ? '鱼体' : '海洋雪'} · 观测窗的直接操作区`, buildWorldInputHTML(scene.id), buildWorldInputEnhancement(scene.id)) });
      }
      if (scene.id === 'evidence') {
        page.programs.push({ key:'sources', ...await insertSource(call, page.path, 'evidence-source-links', { x:58,y:515,width:712,height:256 },
          '科学资料和影片出处', buildSourcesHTML(sources)) });
      }
      await save();
      console.log('PAINTED', scene.name);
    }

    manifest.saved = (await call('file.save', { target:created.target })).data;
    assert.equal(manifest.saved.dirty, false);
    manifest.exports = {};
    const requested = [['offline','html-offline',edition + '.html'], ...(!values.sample ? [['web','web-package',edition + '-网页包.zip']] : [])];
    for (const [key, format, destination] of requested) {
      const product = (await call('document.export', { target:created.target, format, destination })).data;
      assert.equal(product.status, 'written');
      assert.equal(product.exportedRevision, manifest.saved.savedRevision);
      manifest.exports[key] = product;
      await save();
    }
  });
  const delivery = path.join(out, 'delivery');
  await mkdir(delivery, { recursive:true });
  manifest.artifacts = {};
  for (const [name, result] of Object.entries({ glx:manifest.saved, ...manifest.exports })) {
    const target = path.join(delivery, path.basename(result.path));
    await copyFile(result.path, target);
    manifest.artifacts[name] = { path:target, bytes:(await stat(target)).size };
  }
  await copyFile(path.join(local, '../media/Noto-OFL.txt'), path.join(delivery, 'Noto-OFL.txt'));
  await save();
  await copyFile(path.join(run, 'manifest.json'), path.join(out, 'manifest.json'));
  console.log('DELIVERY', path.join(out, 'manifest.json'));
} catch (error) {
  manifest.error = String(error);
  await save();
  throw error;
}
