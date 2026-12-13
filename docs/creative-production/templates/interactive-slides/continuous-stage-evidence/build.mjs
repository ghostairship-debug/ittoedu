import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { withOfficialHost } from '../../../works/blue-descent/src/gateway.mjs';
import { instrumentHTML, instrumentSource, stageFrame, stageHTML, stageImageHeight, stageSource } from './runtime.mjs';

const title = '共享观测与证据研判';
const output = path.resolve(process.argv[2] ?? 'output/creative-reference-20261121/continuous-stage-evidence');
await mkdir(output, { recursive: true });
const run = await mkdtemp(path.join(output, 'assembly-'));
const workspace = path.join(run, 'work');
const evidence = path.join(run, 'host');
await mkdir(workspace);

const archiveImage = path.join(workspace, '2016-mariana-black-smoker.webp');
await sharp(path.resolve(import.meta.dirname, '../../../works/blue-descent/media/vent-black-smoker-noaa.jpg'))
  .resize(stageFrame.width * 2, stageImageHeight * 2, { fit: 'cover', position: 'centre' })
  .withMetadata().webp({ quality: 86 }).toFile(archiveImage);

const palette = { background: '#0b171d', ink: '#ecf0e5', subtle: '#becdca', accent: '#8bd6c1', line: '#37545a' };
const font = 'Microsoft YaHei, PingFang SC, sans-serif';
const names = ['热液过程观察', '对位现场档案', '下一步取证'];
const phases = [
  { title: '下渗', text: '冷海水沿裂缝进入海床。留意蓝色路径从哪里进入。' },
  { title: '受热反应', text: '路径进入高温区域。渗入的海水受热并与岩石反应。' },
  { title: '涌出混合', text: '热液回到海床，在喷口与冷海水混合。记下羽流从哪里开始。' },
];
const decisions = [
  { title: '待判断', text: '选一种下一步行动，检查它能补上哪部分证据。' },
  { title: '拍摄更清晰的照片', text: '新照片能追踪羽流的位置与形状。只凭颜色还无法确定其中的化学成分。' },
  { title: '对比两处水样', text: '用喷口附近与远处海水作对照，可检验两处样本的化学成分差异。' },
];

function text(label, value, x, y, width, height, fontSize, appearance = {}) {
  return { name: 'object.insert', input: { kind: 'text', label, text: value, x, y, width, height,
    appearance: { fontFamily: font, fontSize, color: palette.ink, lineHeight: 1.24, ...appearance } } };
}

function button(label, x, y, width, variant = 'regular') {
  const active = variant === 'primary' || variant === 'selected';
  return text(label, label, x, y, width, 46, 17, {
    align: 'center', verticalAlign: 'middle', bold: active, padding: 3,
    color: active ? palette.background : palette.accent, backgroundColor: active ? palette.accent : '#172b31', backgroundOpacity: 1,
  });
}

function line(x, y, width) {
  return { name: 'object.insert', input: { kind: 'shape', label: '分隔线', shapeType: 'rectangle', x, y, width, height: 1,
    appearance: { fillColor: palette.line, fillOpacity: 1, borderWidth: 0 } } };
}

function frame({ x, y, width, height }) { return { width, height, transform: [1, 0, 0, 1, x, y] }; }

const copy = [
  { title: '追踪热液的路径', lead: '选一个过程阶段，调节示意流速。记下一个观察值，下一页还能看到这次记录。' },
  { title: '把羽流对到现场', lead: '对比前一页示意中的喷口位置与真实黑烟囱。照片给出形状与位置，下一步还需要另一种证据。' },
  { title: '接下来测什么？', lead: '已经看到喷口处出现羽流。如果想判断它的化学成分，下一步怎么取证？' },
];

const matchCut = {
  effect: 'zoom', durationMs: 560, easing: 'cubic-bezier(.2,.7,.25,1)',
  outgoing: { keyframes: [{ transform: 'scale(1)', opacity: 1 }, { offset: .45, transform: 'scale(1.014)', opacity: 1 }, { transform: 'scale(1.025)', opacity: 0 }] },
  incoming: { keyframes: [{ transform: 'scale(1.025)', opacity: 0 }, { offset: .45, transform: 'scale(1.014)', opacity: .18 }, { transform: 'scale(1)', opacity: 1 }] },
};
const forward = { effect: 'slide', direction: 'left', durationMs: 330, easing: 'cubic-bezier(.25,.68,.24,1)' };

const artifacts = await withOfficialHost({ workspace, evidence, port: Number(process.env.GUOLING_REFERENCE_PORT ?? 45701) }, async call => {
  await call('tools.load', { names: ['project.apply', 'batch', 'object.insert', 'object.update', 'media.insert', 'course.configure',
    'surface.configure', 'presentation.update', 'interaction.update', 'document.export', 'view.check'] });
  const { data: project } = await call('file.create', { kind: 'course-v10', name: title + '.glx' });
  const initial = (await call('project.apply', { path: project.course.surfaces[0].path, intent: 'surface.title', title: names[0] })).data.targets[0];
  const others = (await call('project.apply', { path: 'pages', intent: 'surface.add', pages: names.slice(1).map(title => ({ kind: 'slide', title })) })).data.targets;
  const pages = [initial, ...others];
  await call('course.configure', { target: project.target, settings: { title, background: { color: palette.background },
    playback: { controls: 'none', keyboardNavigation: true, hostNavigation: 'intentionally-hidden' } } });
  await call('surface.configure', { target: initial.target, settings: { resize: { designSize: { width: 1440, height: 820 },
    mode: 'preserve', surfaceIds: pages.map(page => page.surfaceId), includeGlobal: true } } });
  await call('batch', { operations: pages.map(page => ({ name: 'surface.configure', input: { target: page.target, settings: { background: { mode: 'inherit' } } } })) });

  async function insertSource(target, name, region, html, source) {
    const from = path.join(workspace, name + '.html');
    await writeFile(from, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body>${html}<script>document.documentElement.dataset.authorSurface = ${JSON.stringify(name)};</script></body></html>`, 'utf8');
    const inserted = (await call('project.apply', { path: target, intent: 'insert', from, region: frame(region) }, `${name}-html`)).data;
    assert.equal(inserted.insertedIds.length, 1);
    const implementation = inserted.files.find(file => file.type === 'source' && !file.path.includes('.dependencies/'));
    assert(implementation, `${name} needs one authorable implementation`);
    await call('project.apply', { path: implementation.path, intent: 'content', content: source }, `${name}-source`);
  }

  async function namedStates(page, entries) {
    const states = [];
    for (const spec of entries) {
      const result = await call('presentation.update', { target: page.target, action: 'add', title: spec.title });
      const state = result.states.find(state => state.title === spec.title);
      assert(state?.stateId && state.target);
      states.push({ ...spec, ...state });
    }
    for (const action of ['set-initial', 'set-thumbnail']) await call('presentation.update', { target: page.target, action, state: states[0].stateId });
    return states;
  }

  async function bind(page, nodeId, action, name) {
    await call('interaction.update', { target: page.target, change: { kind: 'add', rule: {
      name, enabled: true, trigger: { type: 'node.click', nodeId }, conditions: [],
      actions: [{ start: 'after-previous', delayMs: 0, action }],
    } } }, name);
  }

  async function branchControls(page, states, selections) {
    for (const state of states) {
      const shown = selections.map((choice, index) => button(choice.title, 866 + index * 161, 399, 151, state === choice ? 'selected' : 'regular'));
      const reply = await call('batch', { target: state.target, operations: [...shown,
        line(866, 480, 467), text('状态反馈 · ' + state.title, state.text, 866, 504, 467, 85, 22, { color: palette.subtle })] });
      for (const [index, choice] of selections.entries()) {
        if (choice === state) continue;
        const object = reply.products.find(product => product.operationIndex === index);
        assert(object?.instanceId);
        await bind(page, object.instanceId, { type: 'presentation.set', stateId: choice.stateId }, choice.title);
      }
    }
  }

  const phaseStates = await namedStates(pages[0], phases);
  const decisionStates = await namedStates(pages[2], decisions);
  await insertSource('global/underlay.json', 'shared-stage', stageFrame, stageHTML,
    stageSource(phaseStates.map(({ title, stateId }) => ({ title, id: stateId }))));
  await insertSource(pages[0].path, 'continuous-controls', { x: 868, y: 613, width: 466, height: 56 }, instrumentHTML, instrumentSource);

  const routes = [
    [{ label: '对位现场影像 →', to: 1, transition: matchCut }],
    [{ label: '← 回看涌出', to: 0, state: phaseStates[2].stateId, transition: matchCut }, { label: '选择下一步 →', to: 2, transition: forward }],
    [{ label: '← 再看档案', to: 1, transition: { ...forward, direction: 'right' } }, { label: '回到观察 →', to: 0, transition: { ...forward, direction: 'right' } }],
  ];
  for (const [index, page] of pages.entries()) {
    const shared = [line(64, 93, 1270),
      text('本页标题', copy[index].title, 864, 165, 472, 78, 51, { bold: true }),
      text('观察任务', copy[index].lead, 867, 264, 466, 108, 25, { color: palette.subtle }),
      text('章节标识', names[index], 64, 49, 470, 34, 19, { color: palette.accent, bold: true }),
      line(64, 702, 1270)];
    if (index === 1) shared.push({ name: 'media.insert', input: { source: archiveImage, fit: 'cover', frame: frame({ ...stageFrame, height: stageImageHeight }) } },
      text('现场档案来源', 'NOAA Ocean Exploration · 2016 马里亚纳深海探测', 866, 485, 466, 62, 19, { color: palette.subtle }));
    const list = routes[index];
    const reply = await call('batch', { target: page.target, operations: [...shared,
      ...list.map((route, i) => button(route.label, 1169 - (list.length - 1 - i) * 174, 737, 164, i === list.length - 1 ? 'primary' : 'regular'))] });
    for (const [routeIndex, route] of list.entries()) {
      const object = reply.products.find(product => product.operationIndex === shared.length + routeIndex);
      assert(object?.instanceId);
      await bind(page, object.instanceId, { type: 'scene.go', sceneId: pages[route.to].surfaceId, transition: route.transition,
        ...(route.state && { targetStateId: route.state }) }, route.label);
    }
  }

  await branchControls(pages[0], phaseStates, phaseStates);
  await branchControls(pages[2], decisionStates, decisionStates);
  const saved = (await call('file.save', { target: project.target })).data;
  assert.equal(saved.dirty, false);
  const html = (await call('document.export', { target: project.target, format: 'html-offline', destination: title + '.html' })).data;
  assert.equal(html.exportedRevision, saved.savedRevision);

  const location = (index, state) => ({ locationId: pages[index].surfaceId, ...(state && { stateId: state.stateId }) });
  const click = (label, expect) => ({ action: 'click', target: { label }, expect });
  const check = (await call('view.check', { target: pages[0].target, purpose: 'required', viewport: { width: 1440, height: 820 }, steps: [
    click('受热反应', location(0, phaseStates[1])),
    click('涌出混合', location(0, phaseStates[2])),
    click('对位现场影像 →', location(1)),
    click('选择下一步 →', location(2, decisionStates[0])),
    click('拍摄更清晰的照片', location(2, decisionStates[1])),
    click('对比两处水样', location(2, decisionStates[2])),
  ] }, 'verified-native-state-route')).data.check;
  return { revision: saved.savedRevision, pages: names,
    states: { observation: phaseStates.map(state => state.title), judgment: decisionStates.map(state => state.title) },
    nativeNavigation: check.status, evidence };
});

for (const extension of ['glx', 'html']) await copyFile(path.join(workspace, `${title}.${extension}`), path.join(output, `${title}.${extension}`));
await writeFile(path.join(output, 'result.json'), JSON.stringify(artifacts, null, 2) + '\n');
console.log(artifacts);
