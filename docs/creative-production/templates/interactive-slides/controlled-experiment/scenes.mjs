import { readFile } from 'node:fs/promises';

export const title = '控制变量实验';
export const runtimeFrame = { x: 72, y: 288, width: 1456, height: 516, label: '实验装置、比较记录与跨页遮片' };

const ink = '#e9efe6';
const muted = '#b0c2b7';
const green = '#b7edce';
const mono = 'Consolas, monospace';

function text(label, value, x, y, width, height, fontSize, appearance = {}) {
  return { type: 'text', label, text: value, x, y, width, height, appearance: {
    fontFamily: 'Microsoft YaHei, PingFang SC, sans-serif', color: ink, fontSize, lineHeight: 1.35, ...appearance,
  } };
}

function box(label, x, y, width, height, fill) {
  return { type: 'shape', label, x, y, width, height, fill };
}

function frame(index, section, heading, subtitle) {
  return [
    text('系列标题', '实验笔记   /   LAB NOTES', 72, 32, 770, 32, 20, { color: green, fontFamily: mono }),
    text('段落', `${index}  /  03    ${section}`, 934, 32, 594, 32, 20, { color: muted, align: 'right' }),
    box('上框线', 72, 76, 1456, 1, '#38534a'),
    text('页标题', heading, 71, 103, 1457, 102, 66, { fontFamily: 'Songti SC, SimSun, serif', bold: true }),
    text('主问题', subtitle, 73, 208, 1445, 45, 25, { color: muted }),
    box('底框线', 72, 826, 1456, 1, '#38534a'),
    text('说明', '示意模型 · 读数用相对刻度表示', 72, 845, 850, 28, 17, { color: muted }),
  ];
}

function note(label, value, color = green) {
  return text(label, value, 73, 253, 1450, 34, 21, { bold: true, color });
}

function application({ label, name, heading, purpose, plain, caveat, tint }) {
  return { key: label, name, objects: [
    note('应用对象', name, tint),
    box('应用案例底板', 72, 313, 1456, 316, '#142622'),
    box('应用主题色', 72, 313, 4, 316, tint),
    text('应用标题', heading, 115, 348, 1330, 57, 37, { bold: true }),
    text('要解决的情境', purpose, 115, 417, 1327, 51, 25, { color: muted }),
    text('怎么比较', plain, 115, 487, 1326, 43, 26, { color: tint, bold: true }),
    text('实际使用边界', caveat, 115, 550, 1325, 41, 22, { color: muted }),
  ] };
}

export const scenes = [
  { key: 'experiment', name: '控制变量的实验台', initial: 'fixed', objects: frame('01', '控制变量', '同一束光，怎样公平比较？', '固定探头的位置，只改变滤片。再试试把两个条件一起改动。'), states: [
    { key: 'fixed', name: '固定基线', objects: [note('固定基线说明', '保持探头位置。调节滤片衰减，再保存一份对照。')] },
    { key: 'open', name: '解除约束', objects: [note('解除约束说明', '衰减和距离现在都可调。读数改变后，试着辨认各变量的影响。', '#edc495')] },
  ] },
  { key: 'record', name: '保留对照记录', objects: [
    ...frame('02', '比较记录', '先回答条件改了什么。', '两次读数都保存当时的条件。回到实验台继续试，基线仍保留。'),
    note('对照读法', '基线用来找变化。两个条件共同变化时，需要再测一次才能区分影响。'),
  ] },
  { key: 'applications', name: '把方法带进应用', initial: 'camera', objects: frame('03', '方法迁移', '同一读数，两种测量任务。', '实际器材的响应取决于具体条件。先选要回答的问题，再决定保持什么条件。'), states: [
    application({ label: 'camera', name: '摄影滤镜', heading: '比较两块滤镜对画面亮度的影响',
      purpose: '在同一环境中，用相同灯光照向同一场景。',
      plain: '只换滤镜，保持机位、快门、光圈与感光度。',
      caveat: '实际拍摄还可能需要对比颜色和画面边缘的变化。', tint: green }),
    application({ label: 'sensor', name: '传感器标定', heading: '追踪探头的位置怎样改变读数',
      purpose: '用稳定的光源照向有距离刻度的轨道。',
      plain: '保持滤片和光源设置，逐个记录已知位置的读数。',
      caveat: '示意读数可供比较。真实标定应使用器材的有效量程和实际记录。', tint: '#edc495' }),
  ] },
];

export async function buildRuntime({ sceneIds, stateIds }) {
  const page = await readFile(new URL('./instrument.html', import.meta.url), 'utf8');
  return page.replace('/* template destinations */ {}', () => JSON.stringify({ sceneIds, stateIds }));
}
