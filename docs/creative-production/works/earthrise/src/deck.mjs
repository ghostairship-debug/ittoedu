export const canvas = { width: 1600, height: 900 };
export const projectTitle = '地出：从舷窗到三张底片';

const paper = '#f4eee2';
const white = '#f7f2e9';
const dim = '#afb8c6';
const amber = '#ffc57c';
const graphite = '#262c34';
const mono = 'Consolas, monospace';
const gothic = 'Microsoft YaHei, PingFang SC, Noto Sans CJK SC, sans-serif';
const serif = 'Noto Serif CJK SC, Songti SC, SimSun, serif';

export const files = {
  opening: 'recon-window5-0001.jpg',
  blackWhite: 'earthrise-01-as08-13-2329-registered.png',
  colorOne: 'earthrise-02-as08-14-2383-registered.png',
  colorTwo: 'earthrise-03-as08-14-2384-registered.png',
  hero: 'earthrise-hero-nasa-display.jpg',
  exterior: 'recon-exterior-4224.jpg',
  lostWindow: 'recon-window5-3541.jpg',
  recoveredWindow: 'recon-window3-3961.jpg',
  cameraWindow: 'recon-window4-4224.jpg',
  windowFiveBorder: 'recon-window5-border.png',
  windowFourBorder: 'recon-window4-border.png',
  lunar: 'recon-vertical-3601.jpg',
  lunarSecond: 'recon-vertical-4201.jpg',
};

const words = (label, x, y, width, height, fontSize, appearance = {}) => ({
  type: 'text', label, x, y, width, height, appearance: {
    fontFamily: gothic, fontSize, color: white, lineHeight: 1.2, ...appearance,
  },
});
const code = (label, x, y, width = 500, size = 20, color = dim) =>
  words(label, x, y, width, 38, size, { color, fontFamily: mono, letterSpacing: 1.1 });
const title = (label, x, y, width, size = 70, color = white) =>
  words(label, x, y, width, Math.ceil(size * 1.35), size, { color, bold: true, letterSpacing: -1.8 });
const line = (x, y, width, fill = '#464e5a') => rectangle(x, y, width, 1.3, fill);
const rectangle = (x, y, width, height, fill, border = null, shape = 'rectangle') => ({
  type: 'shape', x, y, width, height, fill, border, shape,
});
const still = (key, x, y, width, height, fit = 'cover') => ({ type: 'media', key, x, y, width, height, fit });
const program = (key, label, x, y, width, height) => ({ type: 'program', key, label, x, y, width, height });
const graphic = (key, x = 0, y = 0, width = 1600, height = 900) =>
  ({ type: 'graphic', key, x, y, width, height, fit: 'stretch' });

const control = (label, to, x = 1264, y = 782, width = 255, variant = 'primary') => {
  const primary = variant === 'primary';
  return {
    ...words(label, x, y, width, 58, 23, {
      color: primary ? '#17140f' : white, bold: true, align: 'center', verticalAlign: 'middle',
      backgroundColor: primary ? amber : '#141a23', backgroundOpacity: primary ? 1 : .96,
      borderColor: primary ? amber : '#788496', borderOpacity: 1, borderWidth: 1, padding: 5,
    }),
    to,
  };
};

function marker(section, smallRight = '', light = false) {
  const muted = light ? '#585b60' : '#aab4c4';
  const left = light ? '#6d4b27' : amber;
  return [
    code(section, 79, 45, 664, 19, left),
    words(smallRight, 1080, 44, 440, 36, 17, { align: 'right', color: muted, fontFamily: mono }),
    line(79, 87, 1440, light ? '#bbb09d' : '#404856'),
  ];
}

export const scenes = [
  {
    key: 'opening', name: '01 · 地出', background: '#07090d',
    objects: [
      still('opening', 0, 0, 1600, 900), graphic('openingShade'),
      program('opening', '月面掠影 · 无声重建', 660, 192, 864, 486), graphic('openingReticle', 660, 192, 864, 486),
      ...marker('阿波罗 8 号 · 第 4 圈绕月', '1968.12.24  /  任务影像档案'),
      ...[rectangle(82, 196, 52, 4, amber), title('地出', 75, 219, 570, 165),
        code('E A R T H R I S E', 85, 412, 488, 23, amber),
        title('从舷窗到三张底片', 83, 471, 590, 46),
        words('刚才还在窗外的地球，去哪了？', 85, 568, 595, 65, 28, { color: white })],
      code('NASA SVS · 基于月面资料的重建', 1062, 700, 458, 17),
      control('开始演示  →', 'orbit', 84, 770, 224),
    ],
  },
  {
    key: 'orbit', name: '02 · 第 4 圈', background: '#0d1119',
    objects: [
      graphic('orbitShade'), ...marker('02 / 绕月航线', 'APOLLO 8   ORBIT 04'),
      program('orbit', '绕月视线示意', 619, 148, 900, 640),
      title('先绕过月缘', 78, 187, 560, 76),
      words('那天，他们在拍\n脚下的月球。', 81, 314, 505, 136, 43, { fontFamily: serif }),
      line(84, 496, 456),
      words('月球挡住视线时，地球在背后。飞船绕出来，地球才可能进入视野。', 84, 527, 455, 126, 28, { color: dim, lineHeight: 1.54 }),
      control('←  开场', 'opening', 79, 786, 152, 'secondary'),
      control('第一张底片  →', 'first', 1264, 786),
    ],
  },
  {
    key: 'first', name: '03 · 第一张，是黑白的', background: '#0b0d12',
    objects: [
      ...marker('03 /  第一张底片', '窗口 05   /   摄影：比尔·安德斯'),
      still('blackWhite', 586, 170, 934, 525, 'contain'), graphic('filmBorder', 586, 170, 934, 525),
      title('第一张，', 78, 188, 505, 76), title('是黑白的。', 78, 277, 505, 76),
      words('从右侧 5 号窗，安德斯看见了月缘外的地球。手边相机装着黑白胶片。', 84, 420, 425, 154, 29, { lineHeight: 1.45, color: dim }),
      code('AS08-13-2329', 83, 605, 420, 24, amber),
      code('NASA / JSC  ·  NASA SVS 配准版', 589, 715, 700, 18),
      control('←  第 4 圈', 'orbit', 81, 785, 174, 'secondary'),
      control('换上彩色胶卷  →', 'windows', 1236, 785, 283),
    ],
  },
  {
    key: 'windows', name: '04 · 换一扇窗', background: '#0a0c11', initial: 'investigate',
    objects: [program('windows', '指令舱 · 查证三扇窗', 79, 231, 1440, 520),
      program('audio', '舱内录音 · 换彩色胶卷', 267, 785, 290, 58),
      program('sync', '同一时刻 · 窗内与舱外同步看片', 80, 208, 1440, 425)],
    states: [
      { key: 'investigate', name: '查证三扇舷窗', hidePrograms: ['sync'], objects: [
        ...marker('04 / 查证', '任务时间   MET'),
        title('换好胶卷，地球却不见了', 79, 104, 1220, 58),
        words('从 5 号窗开始。沿不同舷窗的记录，找回地球。', 83, 180, 1160, 46, 24, { color: dim }),
        control('←  黑白底片', 'first', 79, 785, 170, 'secondary'),
        control('拍下彩照  →', '#reveal', 1264, 785),
      ] },
      { key: 'reveal', name: '彩色底片揭幕', hidePrograms: ['windows', 'audio', 'sync'], objects: [
        rectangle(0, 0, 1600, 900, '#07090d'), still('hero', 354, 23, 926, 854, 'contain'),
        graphic('shutter'),
        code('约 075:48:39', 82, 75, 320, 21, amber),
        code('AS08-14-2383', 83, 118, 306, 21, white),
        words('第一张彩色底片\nNASA / 比尔·安德斯', 84, 179, 277, 120, 22, { color: dim, lineHeight: 1.4 }),
        control('回到舷窗', '#investigate', 83, 791, 193, 'secondary'),
        control('为什么换了窗  →', '#explain', 1260, 791, 259),
      ] },
      { key: 'explain', name: '同一时刻的窗内与舱外', hidePrograms: ['windows', 'audio'], objects: [
        ...marker('04 / 同一时刻', 'NASA SVS  ·  帧 4224'),
        title('地球还在，舷窗转过去了', 79, 109, 1440, 59),
        code('A  /  4 号舷窗', 83, 648, 675, 21, amber),
        code('B  /  同时刻的飞船外侧', 812, 648, 690, 21, amber),
        words('绕月让地球越过遮挡，飞船滚转决定哪扇窗能看见它。', 83, 706, 1435, 56, 33),
        control('重看舷窗', '#investigate', 81, 787, 195, 'secondary'),
        control('并看三张底片  →', 'film', 1227, 787, 292),
      ] },
    ],
  },
  {
    key: 'film', name: '05 · 三张底片', background: paper,
    objects: [
      rectangle(0, 0, 1600, 900, paper),
      ...marker('05 / 胶片档案', 'APOLLO 8   ·   三帧已配准', true),
      title('三张照片，第二张成为经典', 80, 110, 1440, 61, graphite),
      words('依照拍摄先后。看月缘与地球之间的空隙怎样改变。', 84, 199, 1360, 48, 26, { color: '#58585e' }),
      program('film', '三张底片 · 交互接触印样', 79, 253, 1440, 505),
      control('←  舷窗证据', 'windows#explain', 80, 783, 185, 'secondary'),
      control('重建如何得出  →', 'proof', 1252, 783, 268),
    ],
  },
  {
    key: 'proof', name: '06 · 月面是另一份记录', background: '#11161e',
    initial: 'plates',
    objects: [
      ...marker('06 / 重建方法', '1968 条带底片   ×   LRO 月形地貌'),
      title('月面，是另一份记录', 78, 121, 1440, 70),
      words('另一台相机每 20 秒拍一张月面。很多年后，研究者把这些地貌重新对了起来。', 83, 207, 1365, 55, 28, { color: dim }),
    ],
    states: [
      { key: 'plates', name: '把照片和月面重合', objects: [
        still('lunar', 79, 285, 981, 485),
        graphic('lunarMarks', 79, 285, 981, 485),
        code('01 / 同一个地貌，出现在底片边缘', 1091, 296, 434, 18, amber),
        words('底片边缘的环形亮痕，与月面图上的地貌在同一位置。', 1090, 374, 410, 143, 31, { lineHeight: 1.5 }),
        words('图中方形深浅边界，是历史底片在重建月面上的投影。', 1092, 573, 410, 116, 22, { color: dim, lineHeight: 1.45 }),
        control('←  三张底片', 'film', 80, 787, 180, 'secondary'),
        control('沿时间查看下一帧', '#sequence', 1203, 787, 316),
      ] },
      { key: 'sequence', name: '连续底片还原姿态', objects: [
        still('lunarSecond', 79, 285, 981, 485),
        graphic('filmBorder', 79, 285, 981, 485),
        code('02 / 连续照片与飞船位置', 1091, 296, 434, 18, amber),
        words('一连串相隔 20 秒的底片，能约束飞船的位置和姿态。', 1090, 371, 408, 155, 31, { lineHeight: 1.5 }),
        words('任务录音与窗外的三张照片，再帮助校对滚转和快门的先后。', 1090, 573, 409, 119, 22, { color: dim, lineHeight: 1.45 }),
        control('←  对齐的月面', '#plates', 80, 787, 203, 'secondary'),
        control('回到那一张  →', 'ending', 1227, 787, 292),
      ] },
    ],
  },
  {
    key: 'ending', name: '07 · 他们拍下了家', background: '#080a0d',
    objects: [
      still('hero', 579, 48, 935, 804, 'contain'), graphic('endingShade'),
      code('1968.12.24  /  AS08-14-2383', 81, 89, 490, 18, amber),
      title('相机转向时，', 78, 231, 666, 66),
      title('他们拍下了家。', 77, 314, 672, 72),
      words('地球从月缘移入画幅。\n飞船仍在绕月，窗外亮着他们要回去的地方。', 84, 456, 520, 174, 28, { fontFamily: serif, lineHeight: 1.49 }),
      code('NASA / 比尔·安德斯', 85, 672, 520, 19),
      control('再看三张底片', 'film', 84, 771, 226, 'secondary'),
      control('资料与署名  →', 'credits', 1264, 785),
    ],
  },
  {
    key: 'credits', name: '资料与署名', background: '#10141c',
    objects: [
      ...marker('档案索引', 'EARTHRISE   /   APOLLO 8'),
      title('资料与署名', 78, 127, 1440, 78),
      line(80, 238, 1440),
      ...[
        ['历史照片', 'NASA / Bill Anders · AS08-13-2329、AS08-14-2383、AS08-14-2384', 'science.nasa.gov/resource/apollo-8s-iconic-earthrise/'],
        ['重建与配准', 'NASA Scientific Visualization Studio / Ernie Wright · Earthrise in 4K', 'svs.gsfc.nasa.gov/4593/   ·   svs.gsfc.nasa.gov/4129/'],
        ['舱内记录', 'NASA Johnson 舱内录音 · Apollo Flight Journal 第 4 圈记录', 'apollojournals.org/afj/ap08fj/16day4_orbit4.html'],
      ].flatMap(([tag, content, link], index) => {
        const y = 272 + 142 * index;
        return [
          words(tag, 83, y, 202, 52, 28, { bold: true, color: amber }),
          words(content, 303, y, 1201, 53, 26), code(link, 307, y + 57, 1175, 17),
          line(80, y + 115, 1440),
        ];
      }),
      words('历史照片与重建画面分别标注。彩照揭幕采用 NASA 发布的横向展示版。', 83, 708, 1400, 54, 21, { color: dim }),
      control('←  结束画面', 'ending', 81, 790, 190, 'secondary'),
      control('从头再看  ↻', 'opening', 1264, 790),
    ],
  },
];
