export const title = '玻璃里的闪电·界面实验室 Slides';
export const runtimeFrame = { x: 76, y: 216, width: 1448, height: 574, label: '界面实验台 · 全局持续 Runtime' };
export const designSize = { width: 1600, height: 900 };

const ink = '#eaf4ed';
const quiet = '#aec5ba';
const hairline = '#435e54';
const serif = 'Songti SC, Noto Serif SC, SimSun, serif';
const sans = 'Microsoft YaHei, PingFang SC, Noto Sans SC, sans-serif';
const handle = (label, text, x, y, width, height, fontSize, options = {}) => ({
  type: 'text', label, text, x, y, width, height, appearance: {
    fontFamily: sans, fontSize, color: ink, verticalAlign: 'middle', lineHeight: 1.16, ...options,
  },
});
const line = (x, y, width, height, fill = hairline) => ({ type: 'shape', label: '分隔线', x, y, width, height, fill });
const rule = (x, y, width, height, fill, label = '原生材质层') => ({ type: 'shape', label, x, y, width, height, fill });
const label = (text, x, y, w, size = 16) => handle(text, text, x, y, w, 27, size, { color: quiet });
const exhibit = (file, description) => ({
  type: 'image', label: description, x: 1326, y: 87, width: 198, height: 85, fit: 'cover', from: `assets/${file}`,
});

const comparisonModes = [['fixedCompare', '固定角度对照'], ['openCompare', '解锁改走另一侧']];
const applicationModes = [['fibre', '光纤导光'], ['screen', '屏幕光学贴合']];

function stateTabs(choices, active) {
  return choices.map(([key, title], index) => ({
    ...handle(title, title, 76 + 239 * index, 830, 221, 45, 19, {
      align: 'center', bold: true, color: active === key ? '#10271e' : '#d2e6db',
      backgroundColor: active === key ? '#c9efda' : '#172824', backgroundOpacity: 1, padding: 5,
    }),
    ...(active === key ? {} : { toState: key }),
  }));
}

function header(kicker, name, question, tokens, image) {
  return [
    line(76, 69, 1448, 1),
    label(kicker, 76, 29, 640),
    handle('幕标题', name, 75, 78, 1075, 92, 70, { bold: true, fontFamily: serif }),
    ...(question ? [handle('操作提示', question, 79, 169, 1035, 32, 20, { color: quiet })] : []),
    handle('幕关键变量', tokens, 1100, 92, 203, 73, 18, { color: quiet, align: 'right' }),
    image,
  ];
}

function footer(text, chapter) {
  return [
    line(76, 818, 1448, 1),
    label(text, 76, 833, 1185, 16),
    handle('原生页识别', chapter, 1290, 832, 234, 29, 15, { color: quiet, align: 'right' }),
  ];
}

export const scenes = [
  {
    key: 'cover', name: '开场 · 玻璃里的闪电',
    objects: [
      line(76, 69, 1448, 1),
      label('界面实验室  /  光学展件', 76, 29, 560),
      handle('主标题', '玻璃里的闪电', 72, 82, 1070, 121, 104, { fontFamily: serif, bold: true }),
      handle('开场引导', '亲手把光送过玻璃。\n接着只换掉它碰到的边界。', 1091, 105, 433, 75, 23, { color: quiet, align: 'right' }),
      { type: 'image', label: '玻璃光导倒角 · 光学静物照片', x: 76, y: 216, width: 1448, height: 539,
        from: fileURLToPath(new URL('./assets/macro-edge.jpg', import.meta.url)), fit: 'cover' },
      ...footer('空气与浸润液会把同一束光送往哪里？', '玻璃里的闪电'),
    ],
  },
  {
    key: 'seek', name: '留住光',
    objects: [
      ...header('玻璃里的闪电  /  01', '让光留在玻璃里', '拖动青色亮环，观察长边在什么角度停止漏光。', '变量\n入射角',
        exhibit('reflection-example.webp', '图例 · 光束在长边完全反射')),
      ...footer('入射角从垂直于玻璃长边的法线量起。', '玻璃 / 空气'),
    ],
  },
  {
    key: 'expose', name: '送达',
    objects: [
      ...header('玻璃里的闪电  /  02', '把光送到感光板', '绕过挡片，调整方向或高度。对准感光板后曝光。', '变量\n发射方向与高度',
        exhibit('sensor-example.webp', '图例 · 光从端面射到感光板')),
      ...footer('感光板记下这次路径的落点。脉冲和显影用演示速度。', '玻璃 / 空气'),
    ],
  },
  {
    key: 'compare', name: '换掉边界', initial: 'fixedCompare',
    objects: [
      ...header('玻璃里的闪电  /  03', '只换掉那条边界', null, '变量\n反射点接触的介质',
        exhibit('boundary-example.webp', '图例 · 浸润液经过反射点')),
      line(76, 818, 1448, 1),
    ],
    states: [
      {
        key: 'fixedCompare', name: '固定角度对照', objects: [
          handle('固定角度操作提示', '保持曝光时的方向和高度，拖动琥珀色亮环，只改变反射点接触的介质。', 79, 169, 1080, 32, 20, { color: quiet }),
          label('同一个反射点  /  浸润液使临界角升高', 601, 839, 920, 16),
          ...stateTabs(comparisonModes, 'fixedCompare'),
        ],
      },
      {
        key: 'openCompare', name: '解锁改走另一侧', objects: [
          handle('解锁改线操作提示', '液面留在切换时的位置。拖青色亮环或移动发射器，试着从玻璃的另一侧绕过湿区，再曝光。', 79, 169, 1080, 32, 20, { color: quiet }),
          label('试走另一条光路  /  原曝光用虚线留在实验台上', 601, 839, 920, 16),
          ...stateTabs(comparisonModes, 'openCompare'),
        ],
      },
    ],
  },
  {
    key: 'record', name: '观测记录',
    objects: [
      ...header('玻璃里的闪电  /  实验记录', '同一束光，两种边界', '回看你刚才的光路，比较它碰到空气和浸润液时的结果。', '保持不变\n发射方向与高度',
        exhibit('print-example.webp', '图例 · 干态与湿态的接触印样')),
      rule(76, 216, 1448, 574, '#121e1c', '观测印样底桌'),
      ...footer('二维模型折射率  空气 1.00  ·  玻璃 1.50  ·  高折射率浸润液 1.47', '斯涅尔定律 / 菲涅耳反射'),
    ],
  },
  {
    key: 'applications', name: '从实验到应用', initial: 'fibre',
    objects: [
      line(76, 69, 1448, 1),
      label('玻璃里的闪电  /  应用', 76, 29, 640),
      handle('幕标题', '从实验到应用', 75, 78, 1050, 92, 70, { bold: true, fontFamily: serif }),
      handle('应用主旨', '同一条光学规律，既能把光留在光纤里，也能减少显示屏内部的反光。', 79, 169, 1260, 32, 20, { color: quiet }),
      line(76, 818, 1448, 1),
      handle('页末主题', '材料与界面', 1255, 834, 269, 31, 15, { color: quiet, align: 'right' }),
    ],
    states: [
      {
        key: 'fibre', name: '光纤导光', objects: [
          handle('光纤动图标注', '光纤纵向剖面  /  光脉冲沿纤芯传信号', 86, 218, 1120, 37, 19, { color: quiet }),
          handle('光纤示意比例', '示意 · 尺度与时间已放大', 1220, 218, 304, 37, 16, { color: quiet, align: 'right' }),
          rule(76, 261, 1448, 392, '#13201e', '剖面图展板'),
          handle('高折射率纤芯', '高折射率纤芯', 91, 667, 645, 48, 31, { bold: true }),
          handle('低折射率包层', '低折射率包层', 822, 667, 661, 48, 31, { bold: true }),
          handle('纤芯传输解释', '光脉冲在纤芯内沿轴向传播，把信号送到另一端。', 91, 716, 651, 36, 19, { color: quiet }),
          handle('包层全反射解释', '纤芯里的光以合适角度射向包层，就会全反射。', 822, 716, 530, 36, 19, { color: quiet }),
          label('来源  Corning · 光纤原理  /  OpenStax · 全反射', 91, 767, 1000, 15),
          ...stateTabs(applicationModes, 'fibre'),
        ],
      },
      {
        key: 'screen', name: '屏幕光学贴合', objects: [
          handle('未贴合对照标题', '盖板与显示层之间有空气隙', 114, 218, 615, 40, 24, { bold: true, align: 'center' }),
          handle('已贴合对照标题', '透明光学胶填满空气隙', 865, 218, 615, 40, 24, { bold: true, align: 'center' }),
          { type: 'image', label: '盖板、空气隙、光学胶与显示层的实际应用图例', x: 76, y: 261, width: 1448, height: 406,
            from: 'assets/screen-bonding.webp', fit: 'contain' },
          handle('贴合图例', '橙色 · 外来光及反射     青色 · 显示层出光', 91, 674, 1030, 29, 16, { color: quiet }),
          handle('光学贴合原理', '折射率更接近盖板的透明胶替代空气后，屏幕内部界面的反光减弱。', 91, 704, 1132, 36, 23, { bold: true }),
          handle('外表面减反膜原理', '盖板外表面仍可能反光。外表面的减反膜利用薄膜干涉，是另一种做法。', 91, 741, 1147, 30, 18, { color: quiet }),
          label('来源  EIZO · 光学贴合  /  Edmund Optics · 光学镀膜', 91, 775, 1089, 15),
          ...stateTabs(applicationModes, 'screen'),
        ],
      },
    ],
  },
];
import { fileURLToPath } from 'node:url';
export { buildRuntime } from './runtime.mjs';

