import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { withOfficialHost } from './gateway.mjs';
import { canvas, files, projectTitle, scenes } from './deck.mjs';
import { graphics } from './graphics.mjs';

const caseRoot = path.dirname(import.meta.dirname);
const mediaRoot = path.join(caseRoot, 'media');
const workRoot = path.resolve('output/earthrise-20261119');
const glxName = '地出.glx';
const htmlName = '地出.html';
const mediaType = { jpg: 'image/jpeg', png: 'image/png', mp3: 'audio/mpeg', mp4: 'video/mp4' };
const dataUrl = (type, bytes) => 'data:' + type + ';base64,' + bytes.toString('base64');
const inlineFile = async filename => dataUrl(mediaType[path.extname(filename).slice(1)], await readFile(path.join(mediaRoot, filename)));
const jpeg = async filename => dataUrl('image/jpeg', await sharp(path.join(mediaRoot, filename)).resize({ width: 2160, withoutEnlargement: true }).jpeg({ quality: 91 }).toBuffer());
const text = (file) => readFile(path.join(import.meta.dirname, file), 'utf8');
const box = ({ x, y, width, height }) => ({ width, height, transform: [1, 0, 0, 1, x, y] });

async function insetWindow(frame, border) {
  const mask = await sharp(path.join(mediaRoot, border)).resize(1920, 1080).png().toBuffer();
  const image = await sharp(path.join(mediaRoot, frame)).resize(1920, 1080).composite([{ input: mask }]).jpeg({ quality: 92 }).toBuffer();
  return dataUrl('image/jpeg', image);
}

const elementCss = `
  * { box-sizing: border-box; }
  html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; }
`;

function localDocument(title, markup, style, script = '') {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${title}</title><style>${elementCss}${style}</style><body>${markup}${script ? `<script>${script}</script>` : ''}</body></html>`;
}

async function prepareInputs(workspace) {
  const folder = path.join(workspace, 'inputs');
  await mkdir(folder, { recursive: true });
  const inputs = {};
  for (const [key, filename] of Object.entries(files)) {
    inputs[key] = path.join(folder, filename);
    await copyFile(path.join(mediaRoot, filename), inputs[key]);
  }
  for (const [key, markup] of Object.entries(graphics)) {
    inputs[key] = path.join(folder, key + '.png');
    await sharp(Buffer.from(markup)).png().toFile(inputs[key]);
  }

  const [windowLab, firstWindow, thirdWindow, fourthWindow, film, orbit, introClip, introPoster, tape, sync, windowClip, exteriorClip, exteriorStill] = await Promise.all([
    text('window-lab.html'), insetWindow(files.lostWindow, files.windowFiveBorder),
    jpeg(files.recoveredWindow), insetWindow(files.cameraWindow, files.windowFourBorder),
    text('film-strip/film-strip.html'), text('geometry/orbit.html'),
    inlineFile('recon-opening-window5-0001-0151.mp4'), jpeg(files.opening), inlineFile('apollo8-onboard-color-film.mp3'),
    text('sync/compare.html'), inlineFile('recon-window4-4164-4284.mp4'), inlineFile('recon-exterior-4164-4284.mp4'), jpeg(files.exterior),
  ]);
  const movie = localDocument('NASA SVS 月面掠影',
    '<video muted playsinline preload="auto" aria-label="月面掠影，无声重建"></video>',
    `body { background: #06090e; } video { display: block; height: 100%; width: 100%; object-fit: cover; filter: saturate(.69) contrast(1.07) brightness(.85); }`,
    `const clip = document.querySelector('video');
    clip.poster = ${JSON.stringify(introPoster)};
    clip.src = ${JSON.stringify(introClip)};
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) clip.play().catch(() => {});`);
  const audio = localDocument('听舱内录音',
    `<button type="button" aria-pressed="false">▶　听舱内录音</button><audio preload="metadata" src="${tape}"></audio>`,
    `body{background:transparent}button{width:100%;height:100%;font:bold 21px 'Microsoft YaHei',sans-serif;color:#f0c591;background:#171e29;border:1px solid #8390a3;cursor:pointer}button:hover,button:focus-visible{border-color:#ffce87;outline:2px solid #ffce87;outline-offset:-3px}`,
    `const audio=document.querySelector('audio'),button=document.querySelector('button');
    function show(playing){button.textContent=playing?'Ⅱ　暂停舱音':'▶　听舱内录音';button.setAttribute('aria-pressed',String(playing));}
    button.addEventListener('click',()=>{if(audio.paused){audio.play().then(()=>show(true)).catch(()=>{button.textContent='再试播放舱音';});}else{audio.pause();show(false);}});
    audio.addEventListener('ended',()=>show(false));`);
  const stripImages = await Promise.all([jpeg(files.blackWhite), jpeg(files.colorOne), jpeg(files.colorTwo)]);
  const programs = {
    'program-opening': movie,
    'program-orbit': orbit,
    'program-windows': windowLab.replace('__WINDOW5__', firstWindow).replace('__WINDOW3__', thirdWindow).replace('__WINDOW4__', fourthWindow),
    'program-film': film.replace('__FRAME_BW__', stripImages[0]).replace('__FRAME_COLOR1__', stripImages[1]).replace('__FRAME_COLOR2__', stripImages[2]),
    'program-audio': audio,
    'program-sync': sync.replace('__WINDOW_CLIP__', windowClip).replace('__EXTERIOR_CLIP__', exteriorClip)
      .replace('__WINDOW_STILL__', await jpeg(files.cameraWindow)).replace('__EXTERIOR_STILL__', exteriorStill),
  };
  for (const [key, markup] of Object.entries(programs)) {
    inputs[key] = path.join(folder, key + '.html');
    await writeFile(inputs[key], markup, 'utf8');
  }
  return inputs;
}

function stateAction(to, currentPage, pages) {
  const [pageKey, stateKey] = to.split('#');
  const page = pageKey ? pages.get(pageKey) : currentPage;
  assert(page, to);
  if (stateKey && page === currentPage) {
    return { type: 'presentation.set', stateId: page.states.get(stateKey).stateId };
  }
  return { type: 'scene.go', sceneId: page.surfaceId,
    ...(stateKey ? { targetStateId: page.states.get(stateKey).stateId } : {}),
    transition: { effect: 'fade', durationMs: 340 },
  };
}

async function paint(call, page, target, inputs, items, links) {
  for (const object of items) {
    const { label, x, y, width, height, key } = object;
    const location = { x, y, width, height };
    switch (object.type) {
      case 'text': {
        const result = await call('object.insert', { target, kind: 'text', label, text: label, ...location, appearance: object.appearance });
        if (object.to) links.push({ page, label, to: object.to, nodeId: result.products[0].instanceId });
        break;
      }
      case 'shape':
        await call('object.insert', { target, kind: 'shape', shapeType: object.shape, ...location,
          appearance: { fillColor: object.fill, fillOpacity: 1, borderWidth: object.border ? 1 : 0, borderColor: object.border ?? object.fill } });
        break;
      case 'media':
      case 'graphic':
        await call('media.insert', { target, source: inputs[key], fit: object.fit, frame: box(object) });
        break;
      case 'program': {
        assert.equal(target, page.target, 'Local program belongs to the editable page');
        const { data } = await call('project.apply', { path: page.path, from: inputs['program-' + key], intent: 'insert', region: box(object) });
        assert.equal(data.insertedIds.length, 1, label);
        page.programs.set(key, { id: data.insertedIds[0], label });
        break;
      }
      default:
        throw Error('Unknown scene object ' + object.type);
    }
  }
}

async function namePrograms(call, page) {
  if (!page.programs.size) return;
  const { data: children } = await call('listChildren', { target: page.target, limit: 100 });
  const programs = new Map([...page.programs.values()].map(program => [program.id, program.label]));
  for (const { target } of children.filter(child => child.label === '源程序')) {
    const { data } = await call('read', { target, detail: 'object' });
    const id = /^\{"id":"([^"]+)"/.exec(data.text)?.[1];
    const label = programs.get(id);
    if (!label) continue;
    await call('object.update', { target: data.target ?? target, properties: { label } });
    programs.delete(id);
  }
  assert.equal(programs.size, 0, 'Every adopted program has an author-facing name');
}

async function hideProgramsInState(call, page, state, keys) {
  if (!keys?.length) return;
  const { data: children } = await call('listChildren', { target: page.target, state: state.stateId, limit: 100 });
  for (const key of keys) {
    const { label } = page.programs.get(key);
    const scoped = children.find(child => child.label === label);
    assert(scoped, label);
    await call('object.update', { target: scoped.target, properties: { visible: false } });
  }
}

await mkdir(workRoot, { recursive: true });
const build = await mkdtemp(path.join(workRoot, 'edit-'));
const workspace = path.join(build, 'work');
const evidence = path.join(build, 'evidence');
console.log('BUILD', build);
const inputs = await prepareInputs(workspace);

await withOfficialHost({ workspace, evidence, port: 45329 }, async call => {
  const { data: created } = await call('file.create', { name: glxName, kind: 'course-v10' });
  const document = created.target;
  const first = (await call('project.apply', { path: created.course.surfaces[0].path,
    intent: 'surface.title', title: scenes[0].name })).data.targets[0];
  const added = (await call('project.apply', { path: 'pages', intent: 'surface.add',
    pages: scenes.slice(1).map(scene => ({ kind: 'slide', title: scene.name })) })).data.targets;
  assert.equal(added.length, scenes.length - 1);
  const pages = new Map([first, ...added].map((page, index) => [scenes[index].key, { ...page, states: new Map(), programs: new Map() }]));
  await call('course.configure', { target: document, settings: { title: projectTitle, background: { color: '#0b0d12' },
    playback: { controls: 'none', keyboardNavigation: true, hostNavigation: 'intentionally-hidden' } } });
  await call('surface.configure', { target: first.target, settings: { resize: { designSize: canvas, mode: 'preserve',
    surfaceIds: [...pages.values()].map(page => page.surfaceId) } } });

  const links = [];
  for (const scene of scenes) {
    const page = pages.get(scene.key);
    await call('surface.configure', { target: page.target, settings: { background: { color: scene.background } } });
    await paint(call, page, page.target, inputs, scene.objects, links);
    await namePrograms(call, page);
    for (const state of scene.states ?? []) {
      const createdState = (await call('presentation.update', { target: page.target, action: 'add', title: state.name })).states[0];
      page.states.set(state.key, createdState);
      await hideProgramsInState(call, page, createdState, state.hidePrograms);
      await paint(call, page, createdState.target, inputs, state.objects, links);
    }
    if (scene.initial) {
      const state = page.states.get(scene.initial).stateId;
      await call('presentation.update', { target: page.target, action: 'set-initial', state });
      await call('presentation.update', { target: page.target, action: 'set-thumbnail', state });
    }
    console.log('Painted', scene.name);
  }

  for (const link of links) {
    await call('interaction.update', { target: link.page.target, change: { kind: 'add', rule: {
      name: link.label, enabled: true, trigger: { type: 'node.click', nodeId: link.nodeId }, conditions: [],
      actions: [{ start: 'after-previous', delayMs: 0, action: stateAction(link.to, link.page, pages) }],
    } } });
  }
  const saved = await call('file.save', { target: document });
  assert.equal(saved.data.dirty, false);
  await call('document.export', { target: document, format: 'html-offline', destination: htmlName });
  const verified = await call('view.check', { target: first.target, viewport: { width: 1440, height: 810 }, purpose: 'required', steps: [
    { action: 'click', target: { label: '开始演示  →' }, expect: { locationId: pages.get('orbit').surfaceId } },
    { action: 'click', target: { label: '第一张底片  →' }, expect: { locationId: pages.get('first').surfaceId } },
    { action: 'click', target: { label: '换上彩色胶卷  →' }, expect: { locationId: pages.get('windows').surfaceId } },
    { action: 'click', target: { label: '拍下彩照  →' }, expect: { locationId: pages.get('windows').surfaceId, stateId: pages.get('windows').states.get('reveal').stateId } },
    { action: 'click', target: { label: '为什么换了窗  →' }, expect: { locationId: pages.get('windows').surfaceId, stateId: pages.get('windows').states.get('explain').stateId } },
    { action: 'click', target: { label: '并看三张底片  →' }, expect: { locationId: pages.get('film').surfaceId } },
  ] });
  await writeFile(path.join(build, 'result.json'), JSON.stringify({ workspace, glxName, htmlName,
    revision: saved.data.savedRevision, check: verified.data.check.status }, null, 2));
  console.log('Exported', path.join(workspace, htmlName));
});
