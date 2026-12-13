export const designSize = { width: 1920, height: 1080 };

export const layout = {
  camera: { x: 600, y: 150, width: 1248, height: 930 },
  rail: { x: 78, width: 467 },
  action: { x: 78, y: 651, width: 467, height: 88 },
};

export const palette = {
  ground: '#0d1012',
  ink: '#eef0e9',
  muted: '#bdc6bd',
  accent: '#d3dfb2',
  paper: '#f0e2c5',
  rule: '#2d3732',
};

const fonts = {
  serif: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", SimSun, serif',
  sans: 'system-ui, "Microsoft YaHei", "PingFang SC", sans-serif',
  mono: '"Cascadia Mono", "Liberation Mono", Consolas, monospace',
};

function text(label, content, x, y, width, height, appearance) {
  return {
    type: 'text', label, text: content, x, y, width, height,
    appearance: { color: palette.ink, fontFamily: fonts.sans, ...appearance },
  };
}

function editorial({ context, kicker, headline, lead, companion }) {
  const { x, width } = layout.rail;
  const image = {
    type: 'image', label: companion.alt, asset: companion.asset,
    x, y: 774, width: 209, height: 134, fit: 'contain',
  };
  return [
    text('任务情境', context, x, 161, width, 32, {
      fontSize: 19, color: palette.accent, lineHeight: 1.25,
    }),
    text('英文档案信息', kicker, x, 218, width, 24, {
      fontFamily: fonts.mono, fontSize: 16, letterSpacing: 1.4, color: palette.muted, lineHeight: 1.25,
    }),
    text('场景标题', headline, x, 254, width, 167, {
      fontFamily: fonts.serif, fontSize: 69, letterSpacing: -1.4, lineHeight: 1.05,
    }),
    text('场景正文', lead, x, 449, 450, 158, {
      fontSize: 26, lineHeight: 1.52, color: palette.muted,
    }),
    { type: 'line', label: '正文与操作区分隔线', x, y: 628, width, height: 1, fill: palette.rule },
    image,
    text('小样说明', companion.caption, 312, 781, 233, 77, {
      fontSize: 20, lineHeight: 1.45,
    }),
    text('小样出处', companion.credit, 312, 866, 233, 45, {
      fontSize: 15, lineHeight: 1.38, color: palette.muted,
    }),
  ];
}

export const slides = [
  {
    key: 'start',
    title: '目击',
    objects: editorial({
      context: '阿波罗 8 号 · 绕月第 4 圈',
      kicker: '24 DEC 1968 / LUNAR ORBIT',
      headline: '地球从\n一扇窗消失',
      lead: '安德斯从月缘上看见地球，拍下第一张黑白照片。再望向 5 号窗，他却以为错过了。',
      companion: {
        asset: 'earthrise-01-as08-13-2329-registered.png',
        alt: '从 5 号窗拍下的第一张黑白地出，低处月缘上方露出地球',
        caption: '第一张地出 · 黑白\nAS08-13-2329',
        credit: '安德斯 摄 · NASA SVS 配准图',
      },
    }),
  },
  {
    key: 'field',
    title: '同秒调查',
    objects: editorial({
      context: '075:48:17 · 暂停任务时钟',
      kicker: 'SAME SECOND / TWO VIEWS',
      headline: '是月缘，\n还是窗缘？',
      lead: '把分析窗缘向左移，再拨到同一秒的舱外。对照地球与窗缘、月缘的位置，留下你的裁片。',
      companion: {
        asset: 'lunar-photo-as08-12-2141.jpg',
        alt: '阿波罗 8 号同期垂直月面底片，可和 LRO 月面地形配准',
        caption: '同期月面底片\n用于核对飞船朝向',
        credit: 'AS08-12-2141 · NASA',
      },
    }),
  },
  {
    key: 'roll',
    title: '窗号与快门',
    objects: editorial({
      context: '绕月第 4 圈 · 随飞船滚转',
      kicker: 'APOLLO 8 / PHOTO SEQUENCE',
      headline: '地球\n换了一扇窗',
      lead: '随着飞船滚转，地球先后出现在 3 号窗和 4 号窗。沿时钟向前，找出哪一刻留下了彩照。',
      companion: {
        asset: 'recon-window3-3961.jpg',
        alt: '075:48:31 的 3 号舱门窗重建，洛弗尔再次看见地球',
        caption: '3 号舱门窗\n洛弗尔重新看见地球',
        credit: '075:48:31 · NASA SVS 重建',
      },
    }),
  },
  {
    key: 'photo',
    title: '首幅彩色地出',
    objects: [...editorial({
      context: '约 075:48:40 · 首幅彩色地出',
      kicker: 'AS08-14-2383 / WILLIAM ANDERS',
      headline: '首幅彩色\n地出',
      lead: '1968 年 12 月 24 日，威廉·安德斯从 4 号窗拍下这张彩照。这个时刻来自重建窗景与照片的配准。',
      companion: {
        asset: 'recon-window4-4224.jpg',
        alt: '与首幅彩照配准的第 4224 帧，重建 4 号窗的取景',
        caption: '拍摄对应的 4 号窗\n比对照片与当时视线',
        credit: '第 4224 帧 · NASA SVS 重建',
      },
    }), {
      type: 'image', label: '首幅彩色地出档案原照 · 主画幅',
      asset: 'earthrise-hero-nasa-display.jpg', x: 600, y: 150,
      width: 1248, height: 702, fit: 'contain',
    }],
  },
  {
    key: 'archive',
    title: '档案回访',
    objects: editorial({
      context: '阿波罗 8 号 · 摄影档案',
      kicker: 'CONTACT SHEET / 24 DEC 1968',
      headline: '把这一秒\n带回来',
      lead: '揭开纸页，看三张地出照片。点你留下的裁片，就能回到原来的任务时刻、视角和取景位置。',
      companion: {
        asset: 'earthrise-03-as08-14-2384-registered.png',
        alt: '三张地出照片中的第三张，低处月缘与黑暗背景中的地球',
        caption: '第二幅彩色地出\nAS08-14-2384',
        credit: '安德斯 摄 · NASA SVS 配准图',
      },
    }),
  },
];

function stateNote(key, title, readout, clue) {
  const { x, y, width } = layout.action;
  return {
    key,
    title,
    objects: [
      text('当前取证位置', readout, x, y + 5, width, 29, {
        fontSize: 19, color: palette.accent, lineHeight: 1.25,
      }),
      text('当前证据提示', clue, x, y + 37, width, 49, {
        fontSize: 22, lineHeight: 1.34,
      }),
    ],
  };
}

export const namedStates = {
  field: [
    stateNote('empty', '空窗', '075:48:17 · 5 号窗原视野', '窗内看不见地球，先查原窗缘。'),
    stateNote('window', '窗缘取证', '075:48:17 · 5 号窗分析层', '地球已经越过原窗缘。虚线标出原边界。'),
    stateNote('exterior', '同秒舱外', '075:48:17 · 舱外重建', '地球仍在月缘上方，两者之间有空隙。'),
  ],
  roll: [
    stateNote('2502', '5 号窗 · 黑白底片', '075:47:42.367 · 5 号窗', '地球刚露出月缘，对应第一张黑白照片。'),
    stateNote('3541', '5 号窗 · 空窗', '075:48:17 · 5 号窗', '地球离开 5 号窗视野，同秒舱外仍可见。'),
    stateNote('3961', '3 号窗 · 重见地球', '075:48:31 · 3 号窗', '洛弗尔从舱门窗重新看见地球。'),
    stateNote('4224', '4 号窗 · 首彩重建', '075:48:39.767 · 4 号窗', '这帧重建与首幅彩色照片配准。'),
  ],
};
