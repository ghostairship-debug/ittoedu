import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withOfficialHost } from '../../../works/earthrise/src/gateway.mjs';
import { stageDocument } from './stage.mjs';

const name = '同刻取证与裁片回访';
const filename = `${name}.glx`;
const html = `${name}.html`;
const designSize = { width: 1600, height: 900 };
const ground = '#10201f';
const ink = '#ecf3e8';
const muted = '#bed1c5';
const accent = '#d9edb8';
const sans = 'Microsoft YaHei, Noto Sans CJK SC, sans-serif';
const serif = 'Songti SC, Noto Serif CJK SC, SimSun, serif';
const destination = path.resolve(process.argv[2] ?? import.meta.dirname);
const evidenceRoot = path.resolve('output/interactive-slides-templates/same-moment-evidence');

const chapters = [
  {
    key: 'compare', title: '同刻对照', kicker: '角度改变 · 时刻不变',
    headline: '是物体在动，\n还是视角在变？',
    body: '拨动视角滑条，对照同一时刻的两束视线。移动白色取景框，把能支持你判断的部分留下。',
    default: 'inside',
    states: [
      { key: 'inside', title: '窗内视角', clock: '14:06:20', detail: '一个亮点落进前景结构的缺口。它与外侧标尺的位置关系还无法确定。', view: 0, moment: 1 },
      { key: 'outside', title: '窗外视角', clock: '14:06:20', detail: '侧面能看到亮点与标尺之间的间隔。窗内看见的重叠来自视线方向。', view: 1, moment: 1 }
    ]
  },
  {
    key: 'timeline', title: '时刻索引', kicker: '视角固定 · 改变时刻',
    headline: '沿时间找到\n关键证据。',
    body: '回看前后三个节点，比较亮点经过标尺时的相对位置。选一帧作时间证据，也可以保留多张比较。',
    default: 'reference',
    states: [
      { key: 'before', title: '靠近标尺前', clock: '14:05:50', detail: '亮点还在标尺之前。先确认两者存在间隔，再看随后位置如何变化。', view: 1, moment: 0 },
      { key: 'reference', title: '同刻基准', clock: '14:06:20', detail: '这与同刻对照共用一个时间和外侧角度，可以对照前后取证。', view: 1, moment: 1 },
      { key: 'after', title: '离开标尺后', clock: '14:06:50', detail: '亮点移到标尺之外。三帧连起来才能解释它的运动方向。', view: 1, moment: 2 }
    ]
  },
  {
    key: 'archive', title: '证据回访', kicker: '把结果带回原处',
    headline: '一张裁片，\n一条线索。',
    body: '任选一张本次裁片，纸封会收回，观察窗回到原时刻和取景位置。比较能说明什么，以及还需要哪一个证据。',
    states: []
  }
];

function text(label, value, x, y, width, height, appearance = {}) {
  return { name: 'object.insert', input: { kind: 'text', label, text: value, x, y, width, height, appearance: {
    fontFamily: sans, fontSize: 22, color: ink, lineHeight: 1.28, ...appearance
  } } };
}

function rule(y, width = 1456) {
  return { name: 'object.insert', input: { kind: 'shape', shapeType: 'rectangle', label: '分隔线',
    x: 72, y, width, height: 1, appearance: { fillColor: '#42615a', fillOpacity: 1, borderWidth: 0 } } };
}

function pageObjects(chapter) {
  return [
    text('模板身份', name, 72, 52, 1000, 40, { fontSize: 19, bold: true, color: accent }), rule(104),
    text('阅读提示', chapter.kicker, 72, 163, 480, 39, { fontSize: 20, color: accent }),
    text('页面标题', chapter.headline, 66, 235, 502, 166, { fontFamily: serif, fontSize: 54, bold: true, lineHeight: 1.12 }),
    text('页面正文', chapter.body, 72, 432, 455, 137, { fontSize: 25, color: muted, lineHeight: 1.47 }),
    rule(607, 454),
    text('示意说明', '画面与时间均为示意素材，可换成你的实录。', 72, 818, 1250, 39, { fontSize: 16, color: muted }),
  ];
}

await mkdir(destination, { recursive: true });
await mkdir(evidenceRoot, { recursive: true });
const run = await mkdtemp(path.join(evidenceRoot, 'assembly-'));
const workspace = path.join(run, 'workspace');
const proof = path.join(run, 'evidence');
const port = Number(process.env.GUOLING_EVIDENCE_TEMPLATE_PORT ?? '45662');

const metadata = await withOfficialHost({ workspace, evidence: proof, port }, async call => {
  await call('tools.load', { names: ['project.apply', 'batch', 'object.insert', 'object.update', 'course.configure',
    'surface.configure', 'document.export', 'presentation.update'] });
  const { data: file } = await call('file.create', { kind: 'course-v10', name: filename });
  const { data: first } = await call('project.apply', { path: file.course.surfaces[0].path, intent: 'surface.title', title: chapters[0].title });
  const { data: following } = await call('project.apply', { path: 'pages', intent: 'surface.add',
    pages: chapters.slice(1).map(({ title }) => ({ kind: 'slide', title })) });
  const pages = [first.targets[0], ...following.targets];
  await call('course.configure', { target: file.target, settings: { title: name, background: { color: ground },
    playback: { controls: 'none', keyboardNavigation: true, hostNavigation: 'intentionally-hidden' } } });
  await call('surface.configure', { target: pages[0].target, settings: { resize: { designSize, mode: 'preserve',
    surfaceIds: pages.map(page => page.surfaceId), includeGlobal: true } } });
  const config = {};
  for (const [index, chapter] of chapters.entries()) {
    const page = pages[index];
    const operations = pageObjects(chapter);
    const base = await call('batch', { target: page.target, operations }, `page-${chapter.key}`);
    assert.equal(base.products?.length, operations.length);
    const endpoints = [];
    for (const state of chapter.states) {
      const result = await call('presentation.update', { target: page.target, action: 'add', title: state.title });
      const { target, stateId } = result.states[0];
      await call('batch', { target, operations: [
        text('状态时刻', `${state.clock}   ·   ${state.title}`, 72, 630, 456, 41, { fontSize: 19, color: accent, bold: true }),
        text('状态证据说明', state.detail, 72, 681, 457, 105, { fontSize: 21, color: muted, lineHeight: 1.42 }),
      ] }, `state-${state.key}`);
      const { detail: _caption, ...runtimeState } = state;
      endpoints.push({ ...runtimeState, stateId });
    }
    if (chapter.default) for (const action of ['set-initial', 'set-thumbnail']) {
      await call('presentation.update', { target: page.target, action, state: endpoints.find(state => state.key === chapter.default).stateId });
    }
    config[chapter.key] = { title: chapter.title, sceneId: page.surfaceId, default: chapter.default, endpoints };
  }
  const source = path.join(workspace, 'evidence-stage.html');
  await writeFile(source, await stageDocument(config));
  const { data: installed } = await call('project.apply', { path: 'global/overlay.json', intent: 'insert', from: source,
    region: { width: 946, height: 650, transform: [1, 0, 0, 1, 582, 151] } });
  assert.equal(installed.insertedIds.length, 1);
  await call('object.update', { path: installed.path, properties: { label: '共享取景台 · 对照、裁片与纸封' } });
  const { data: saved } = await call('file.save', { target: file.target });
  assert.equal(saved.currentRevision, saved.savedRevision);
  assert.equal(saved.dirty, false);
  const { data: exported } = await call('document.export', { target: file.target, format: 'html-offline', destination: html });
  assert.equal(exported.exportedRevision, saved.savedRevision);
  return { revision: saved.savedRevision, config, exported };
});

const glx = path.join(destination, filename);
const playback = path.join(run, html);
await copyFile(path.join(workspace, filename), glx);
await copyFile(path.join(workspace, html), playback);
await writeFile(path.join(run, 'result.json'), JSON.stringify({ ...metadata, glx, playback, evidence: proof }, null, 2) + '\n');
console.log('GLX', glx, '\nHTML', playback);
