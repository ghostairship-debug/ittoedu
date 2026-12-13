import path from 'node:path';

const works = path.resolve(import.meta.dirname, '../../works');
const sans = 'Microsoft YaHei, PingFang SC, Noto Sans CJK SC, sans-serif';
const serif = 'Noto Serif CJK SC, Songti SC, SimSun, serif';
const mono = 'Consolas, monospace';
const earth = { bg: '#eee9dd', ink: '#23262a', dim: '#53514c', accent: '#89492f', rule: '#bfb3a1' };
const ocean = { bg: '#041523', ink: '#e8f0ec', dim: '#adbed0', accent: '#62dfcf', rule: '#375770' };

export const canvas = { width: 1600, height: 900 };

function text(label, value, x, y, width, height, fontSize, color, style = {}) {
  return { name: 'object.insert', input: { label, kind: 'text', text: value, x, y, width, height,
    appearance: { fontSize, fontFamily: sans, color, lineHeight: 1.28, ...style } } };
}

function bar(x, y, width, height, color, label = '分隔线') {
  return { name: 'object.insert', input: { kind: 'shape', shapeType: 'rectangle', label, x, y, width, height,
    appearance: { fillColor: color, fillOpacity: 1, borderWidth: 0 } } };
}

function image(file, x, y, width, height, fit = 'contain') {
  return { name: 'media.insert', input: { source: file, fit, frame: { width, height, transform: [1, 0, 0, 1, x, y] } } };
}

function title(value, x, y, width, height, fontSize, theme) {
  return text('主标题', value, x, y, width, height, fontSize, theme.ink, { fontFamily: serif, bold: true, lineHeight: 1.18 });
}

function eyebrow(label, value, x, y, width, theme) {
  return text(label, value, x, y, width, 38, 20, theme.accent, { fontFamily: mono, letterSpacing: 1.3, bold: true });
}

function frame(theme, title, series, index) {
  return [
    eyebrow('系列', series, 80, 42, 760, theme),
    text('段落', `${String(index).padStart(2, '0')}  /  03    ${title}`, 1000, 42, 520, 36, 19, theme.dim, { align: 'right' }),
    bar(80, 92, 1440, 1, theme.rule),
    bar(80, 795, 1440, 1, theme.rule),
  ];
}

function body(label, value, x, y, width, height, theme, size = 27) {
  return text(label, value, x, y, width, height, size, theme.dim);
}

const moon = (filename) => path.join(works, 'earthrise', 'media', filename);
const sea = (filename) => path.join(works, 'blue-descent', 'media', filename);
const titleEarth = '地出 · 档案讲演';
const titleOcean = '深蓝之下 · 科学讲演';
const windowFive = 'recon-window5-3541.jpg';
const exterior = 'recon-exterior-3541.jpg';
const colourPhoto = 'earthrise-hero-display.jpg';
const blackWhitePhoto = 'earthrise-01-as08-13-2329-registered.png';

export function earthriseSlides(windowFrame) {
  const series = 'APOLLO 08   /   1968.12.24';
  return {
    name: titleEarth,
    theme: earth,
    slides: [
      { name: '档案', operations: [
        ...frame(earth, '档案', series, 1),
        eyebrow('任务时间', '约 075:47:42', 80, 187, 480, earth),
        title('地出', 76, 246, 500, 166, 128, earth),
        body('开场问题', '一张黑白照片之后，\n地球为什么从窗里消失？', 82, 457, 504, 128, earth, 32),
        bar(630, 139, 890, 548, '#252625', '黑白档案照片底衬'),
        image(moon(blackWhitePhoto), 650, 155, 850, 516),
        body('图片来源', 'AS08-13-2329  ·  NASA / Bill Anders，NASA SVS 配准', 630, 709, 890, 36, earth, 20),
      ] },
      { name: '同秒对照', operations: [
        ...frame(earth, '同秒对照', series, 2),
        title('月缘和窗缘，谁挡住了地球？', 78, 126, 1444, 84, 53, earth),
        eyebrow('窗内视角', '075:48:17   5 号窗', 80, 246, 710, earth),
        eyebrow('舱外视角', '同秒   舱外', 812, 246, 710, earth),
        image(windowFrame, 80, 284, 709, 399),
        image(moon(exterior), 812, 284, 709, 399),
        body('对照结论', '舱外仍能看到月缘上方的地球。由 5 号窗望去，视线已被窗缘截住。', 80, 702, 1190, 40, earth, 24),
        body('重建来源', '重建：NASA SVS，帧 3541', 80, 748, 1180, 34, earth, 19),
      ] },
      { name: '彩照揭示', operations: [
        ...frame(earth, '彩照揭示', series, 3),
        eyebrow('照片时间', '约 075:48:40   /   4 号窗', 80, 184, 610, earth),
        title('首张彩色地出', 78, 265, 690, 124, 76, earth),
        body('结论', '飞船姿态和取景窗口都在变化。\n换到 4 号窗后，安德斯拍下这张彩照。', 82, 428, 610, 130, earth, 31),
        body('照片编号与来源', 'AS08-14-2383  ·  NASA / Bill Anders', 82, 657, 650, 45, earth, 21),
        bar(808, 130, 680, 645, '#121116', '彩照底衬'),
        image(moon(colourPhoto), 822, 144, 652, 617),
      ] },
    ],
  };
}

export function oceanSlides() {
  const series = 'DEEP OCEAN   /   深海观察';
  return {
    name: titleOcean,
    theme: ocean,
    slides: [
      { name: '所见', operations: [
        ...frame(ocean, '所见', series, 1),
        image(sea('vent-black-smoker-noaa.jpg'), 80, 158, 928, 522),
        eyebrow('档案地点', '马里亚纳  /  约 3,290 m', 1064, 163, 460, ocean),
        title('海底在\n「冒烟」？', 1055, 234, 475, 255, 92, ocean),
        body('提问', '先看羽流从哪里出现，再想它为什么是黑的。', 1065, 523, 440, 120, ocean, 28),
        body('实录来源', 'NOAA Ocean Exploration  ·  2016 Deepwater Exploration of the Marianas', 80, 705, 1010, 46, ocean, 21),
      ] },
      { name: '成因', operations: [
        ...frame(ocean, '成因', series, 2),
        title('冷海水遇到热液，矿物形成颗粒', 78, 131, 1420, 95, 59, ocean),
        image(sea('vent-black-smoker-noaa.jpg'), 80, 255, 795, 447),
        eyebrow('测量对象', '339 °C  /  喷口流体', 940, 270, 574, ocean),
        body('混合与析出', '热液携带溶解的成分。流出喷口后，接触冷海水，矿物析出并被水流带走，形成可见羽流。', 940, 348, 574, 220, ocean, 30),
        body('现象说明', '温度来自探测记录。影像能看见羽流的形态。', 940, 620, 574, 92, ocean, 23),
        body('实录来源', 'NOAA Ocean Exploration · EX1605L1，Dive 11', 80, 733, 825, 35, ocean, 20),
      ] },
      { name: '证据判断', operations: [
        ...frame(ocean, '证据判断', series, 3),
        title('一张影像可以告诉我们什么？', 78, 146, 1440, 93, 63, ocean),
        image(sea('tubeworms-tempus-fugit-noaa.jpg'), 702, 288, 818, 460),
        eyebrow('影像观察', '看见了什么', 80, 291, 590, ocean),
        body('可见证据', '热液区的管虫群落，与周围生境的空间关系。', 80, 346, 560, 116, ocean, 28),
        eyebrow('研究问题', '还需要测量什么', 80, 510, 590, ocean),
        body('进一步证据', '若要判断它们如何从共生细菌获取营养，还需岩芯、流体或生物样本等研究资料。', 80, 564, 560, 145, ocean, 27),
        body('管虫照片来源', 'NOAA Ocean Exploration  ·  2011 加拉帕戈斯裂谷航次', 702, 752, 818, 34, ocean, 18),
      ] },
    ],
  };
}
