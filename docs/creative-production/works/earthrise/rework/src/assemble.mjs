import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withOfficialHost } from '../../src/gateway.mjs';

const sourceRoot = import.meta.dirname;
const archive = path.resolve(sourceRoot, '../../media');
const outputRoot = path.resolve('output/earthrise-rework');
const title = '地出 · 取证版';
const canvas = { width: 1920, height: 1080 };
const fullFrame = { ...canvas, transform: [1, 0, 0, 1, 0, 0] };
const port = Number(process.env.GUOLING_EARTHRISE_REWORK_PORT || 45376);

const scenes = [
  { file: 'editorial/01-opening.html', title: '01 · 地出', label: '地出 · 片头与月缘', backdrop: '#101014' },
  { file: 'editorial/02-orbit.html', title: '02 · 第 4 圈', label: '绕过月缘 · 轨道示意', backdrop: '#f7f6f2' },
  { file: 'editorial/03-first.html', title: '03 · 第一张底片', label: '第一张底片 · 窗景与黑白影像', backdrop: '#101014' },
  { file: 'investigation.html', title: '04 · 找回地球', label: '找回地球 · 同秒调查与两条证据线', backdrop: '#101014', bridge: true,
    states: ['空窗', '窗框调查', '月缘调查', '彩照', '证据合流'] },
  { file: 'editorial/05-prints.html', title: '05 · 三张照片', label: '三张底片 · 接触印样', backdrop: '#f7f6f2', bridge: true },
  { file: 'editorial/06-match.html', title: '06 · 怎样知道飞船在转', label: '档案配准 · 月面比较和飞船外视', backdrop: '#f7f6f2',
    states: ['月面比对', '飞船外视'] },
  { file: 'editorial/07-return.html', title: '07 · 回到那一张', label: '回到那一张 · 首幅彩照与私人裁片', backdrop: '#101014', bridge: true },
  { file: 'editorial/08-credits.html', title: '08 · 资料与署名', label: '任务档案 · 资料与署名', backdrop: '#f7f6f2', nativeHeading: true },
];

// Each authored page has its own DOM. Only the surrounding component scope
// carries the selected source region across pages and into a remounted view.
const evidenceBridge = `
export default ({ root, scope, observe }) => {
  const key = 'earthrise.evidence.v2';
  const investigation = root?.querySelector('[data-earth-investigation]');
  const viewer = investigation ?? root?.querySelector('[data-earth-evidence]');
  if (!viewer) return;

  observe(key, value => {
    const next = JSON.stringify(value ?? null);
    if (viewer.getAttribute('data-earth-restore') !== next) viewer.setAttribute('data-earth-restore', next);
  });

  if (investigation) {
    let previous = investigation.getAttribute('data-earth-capture');
    const watcher = new MutationObserver(() => {
      const next = investigation.getAttribute('data-earth-capture');
      if (next === previous || next === null) return;
      previous = next;
      let value;
      try { value = JSON.parse(next); } catch { return; }
      if (value !== null && (value.frame !== 3541 || !['window', 'horizon'].includes(value.kind)
        || !['personal', 'archive'].includes(value.source)
        || !['x', 'y', 'w', 'h'].every(name => Number.isFinite(value.region?.[name])))) return;
      scope.state.set(key, value);
    });
    watcher.observe(investigation, { attributes: true, attributeFilter: ['data-earth-capture'] });
    scope.cleanup(() => watcher.disconnect());
  }
};`;

async function absent(file) {
  try { await stat(file); } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('Choose a fresh delivery directory to preserve existing project: ' + file);
}

async function prepareInputs(workspace) {
  const inputs = path.join(workspace, '.assembly-input');
  await mkdir(inputs, { recursive: true });
  const [css, js] = await Promise.all([
    readFile(path.join(sourceRoot, 'editorial/editorial.css'), 'utf8'),
    readFile(path.join(sourceRoot, 'editorial/editorial.js'), 'utf8'),
    cp(archive, path.join(inputs, 'media'), { recursive: true, filter: item => !item.endsWith('manifest.md') }),
  ]);
  return Promise.all(scenes.map(async scene => {
    const input = path.join(inputs, path.basename(scene.file));
    const authoredFile = scene.file.startsWith('editorial/') ? scene.file.replace(/\.html$/, '.source') : scene.file;
    const source = (await readFile(path.join(sourceRoot, authoredFile), 'utf8'))
      .replace('/* editorial style */', () => css.trim())
      .replace('/* editorial runtime */', () => js.trim());
    await writeFile(input, source.replaceAll('../media/', 'media/'), 'utf8');
    return input;
  }));
}

async function adoptSource(call, page, spec, input) {
  const { data } = await call('project.apply', { path: page.path, from: input, intent: 'insert', region: fullFrame });
  assert.equal(data.insertedIds.length, 1, spec.label);
  const { data: children } = await call('listChildren', { target: page.target, limit: 30 });
  assert.equal(children.length, 1, 'Expected one authored source on the initial page');
  await call('object.update', { target: children[0].target, properties: { label: spec.label } });
  let enhancement;
  if (spec.bridge) {
    const view = data.files.find(file => file.path.endsWith('.view.js') && !file.path.includes('.dependencies/'));
    assert(view, 'Source entry path for ' + spec.label);
    const { data: enhanced } = await call('project.apply', { path: view.path, intent: 'enhance', content: evidenceBridge });
    enhancement = enhanced.enhancementPath ?? enhanced.path;
  }
  return { files: data.files.map(({ path, type }) => ({ path, type })),
    diagnostics: data.diagnostics.map(({ code, level, message }) => ({ code, level, message })), enhancement };
}

async function defineStates(call, page, titles) {
  const states = [];
  for (const title of titles) {
    const { states: [state] } = await call('presentation.update', { target: page.target, action: 'add', title });
    states.push({ title, stateId: state.stateId });
  }
  if (states.length) {
    const { stateId } = states[0];
    await call('presentation.update', { target: page.target, action: 'set-initial', state: stateId });
    await call('presentation.update', { target: page.target, action: 'set-thumbnail', state: stateId });
  }
  return states;
}

async function addCreditsHeading(call, page) {
  return call('object.insert', { target: page.target, kind: 'text', label: '原始影像、重建与记录', text: '原始影像、重建与记录',
    x: 164, y: 207, width: 1500, height: 73, appearance: {
      fontFamily: 'Microsoft YaHei, PingFang SC, Noto Sans CJK SC, sans-serif', fontSize: 26, color: '#24242a',
      verticalAlign: 'middle', lineHeight: 1.3,
    } });
}

await mkdir(outputRoot, { recursive: true });
const workspace = process.argv[2] ? path.resolve(process.argv[2]) : await mkdtemp(path.join(outputRoot, 'build-'));
const evidence = path.join(workspace, '.assembly-evidence');
const glx = title + '.glx';
const html = title + '.html';
await Promise.all([absent(path.join(workspace, glx)), absent(path.join(workspace, html))]);
const inputs = await prepareInputs(workspace);

await withOfficialHost({ workspace, evidence, port }, async call => {
  const { data: created } = await call('file.create', { name: glx, kind: 'course-v10' });
  const { target } = created;
  const { data: { targets: [first] } } = await call('project.apply', {
    path: created.course.surfaces[0].path, intent: 'surface.title', title: scenes[0].title,
  });
  const { data: { targets: others } } = await call('project.apply', {
    path: 'pages', intent: 'surface.add', pages: scenes.slice(1).map(({ title }) => ({ title, kind: 'slide' })),
  });
  const pages = [first, ...others];
  assert.equal(pages.length, scenes.length);
  await call('course.configure', { target, settings: { title, background: { color: '#101014' },
    playback: { controls: 'none', keyboardNavigation: false, hostNavigation: 'intentionally-hidden' } } });
  await call('surface.configure', { target: first.target, settings: { resize: { designSize: canvas, mode: 'preserve',
    surfaceIds: pages.map(page => page.surfaceId) } } });

  const delivery = [];
  for (const [index, spec] of scenes.entries()) {
    const page = pages[index];
    await call('surface.configure', { target: page.target, settings: { background: { color: spec.backdrop } } });
    const adopted = await adoptSource(call, page, spec, inputs[index]);
    const states = await defineStates(call, page, spec.states ?? []);
    if (spec.nativeHeading) await addCreditsHeading(call, page);
    delivery.push({ title: spec.title, pageId: page.surfaceId, path: page.path, states, ...adopted });
  }

  const saved = await call('file.save', { target });
  assert.equal(saved.data.dirty, false);
  await call('document.export', { target, format: 'html-offline', destination: html });
  const result = { glx: path.join(workspace, glx), html: path.join(workspace, html),
    savedRevision: saved.data.savedRevision, scenes: delivery };
  await writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log('GLX:', result.glx);
  console.log('HTML:', result.html);
});
