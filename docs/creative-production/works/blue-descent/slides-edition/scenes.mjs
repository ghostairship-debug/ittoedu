export const canvas = { width: 1440, height: 900 };
export const projectTitle = '深蓝之下 · 一次 4000 米的下潜';
export const archiveFrame = { x: 36.9, y: 166.62, width: 746.2, height: 419.74 };

export const files = {
  hero: '../commercial/media/water-surface.webp',
  fish: '../commercial/media/fish-reference.webp',
  vent: '../media/vent-black-smoker-noaa.jpg',
  worms: '../media/tubeworms-tempus-fugit-noaa.jpg',
  crossota: '../commercial/media/crossota-dive.mp4',
  crossotaPoster: '../media/jellyfish-crossota-poster.jpg',
  crossotaStill: '../media/jellyfish-crossota-noaa.jpg',
  rov: '../media/rov-deep-discoverer-noaa.jpg',
};

export const sources = {
  light: { label: '海水中的光', href: 'https://oceanservice.noaa.gov/facts/light_travel.html' },
  colour: { label: '为什么深海里常见红色动物', href: 'https://oceanexplorer.noaa.gov/ocean-fact/red-color/' },
  luminosity: { label: '生物发光与反照明', href: 'https://www.whoi.edu/ocean-learning-hub/ocean-facts/how-does-bioluminescence-work/' },
  pressure: { label: '海洋深度与水压', href: 'https://oceanservice.noaa.gov/facts/pressure.html' },
  snow: { label: '海洋雪', href: 'https://oceanexplorer.noaa.gov/ocean-fact/marinesnow/' },
  cycle: { label: '热液喷口', href: 'https://oceanexplorer.noaa.gov/wp-content/uploads/2022/10/hydrothermal-vents-fact-sheet.pdf' },
  vent: { label: '马里亚纳黑烟囱', href: 'https://oceanexplorer.noaa.gov/multimedia/edu-themes-vents-and-volcanoes-media-multimedia-smoker/' },
  production: { label: '光合作用与化能合成', href: 'https://oceanexplorer.noaa.gov/ocean-fact/photochemo/' },
  worms: { label: 'Tempus Fugit 管虫群落', href: 'https://oceanexplorer.noaa.gov/multimedia/daily-image-media-20200714/' },
  crossota: { label: '2016 马里亚纳 Crossota 水母', href: 'https://www.noaa.gov/stories/beauty-in-motion-jellyfish-thats-turning-heads' },
  rov: { label: 'Deep Discoverer 照亮断层壁', href: 'https://oceanexplorer.noaa.gov/multimedia/deep-discoverer/' },
};

const column = { x: 892, width: 490 };
const ink = '#f2f0e6';
const bodyColor = '#cbd9d7';
const muted = '#a3bfbc';
const mint = '#9fe1d3';
const pale = '#c9eee5';
const lineColor = '#31545a';
const serif = 'Blue Descent Serif';
const sans = 'Blue Descent Sans';

function text(label, value, y, height, options = {}) {
  const { x = column.x, width = column.width, fontSize = 24, fontFamily = sans, color = bodyColor, lineHeight = 1.43, ...appearance } = options;
  return {
    kind: 'text', type: 'text', label, text: value, x, y, width, height,
    appearance: { fontSize, fontFamily, color, lineHeight, ...appearance },
  };
}

function rule(label, x, y, width, fill = lineColor, height = 1) {
  return {
    kind: 'shape', type: 'shape', label, x, y, width, height,
    fill, opacity: 1, appearance: { fillColor: fill, fillOpacity: 1, borderWidth: 0 },
  };
}

function header(section, title, fontSize = 52) {
  return [
    rule('章节引线', column.x, 108, 34, mint, 2),
    text('章节与航区', section, 92, 38, { x: column.x + 51, width: column.width - 51, fontSize: 17, lineHeight: 1.32, color: mint }),
    text('主标题', title, 155, 140, { fontSize, fontFamily: serif, lineHeight: 1.18, color: ink }),
  ];
}

function paragraph(label, value, y = 314, height = 115) {
  return text(label, value, y, height);
}

function note(label, value, y, height = 66) {
  return text(label, value, y, height, { fontSize: 18, color: muted, lineHeight: 1.4 });
}

function subhead(label, value, y) {
  return text(label, value, y, 40, { fontSize: 21, color: pale, lineHeight: 1.25 });
}

function media(kind, key, label, frame = archiveFrame, poster) {
  return { kind, type: kind, media: key, key, label, ...frame, fit: 'contain', ...(poster && { poster }) };
}

function credit(label, value, y = 610, height = 64, width = archiveFrame.width) {
  return text(label, value, y, height, { x: archiveFrame.x, width, fontSize: 17, lineHeight: 1.4, color: muted });
}

export const scenes = [
  {
    id: 'surface', name: '水面｜阳光照不到的地方', title: '深蓝之下', depth: 0,
    nextLabel: '沿光线下潜', widget: 'surface', sourceKeys: ['light'],
    objects: [
      rule('封面题记引线', column.x, 159, 33, mint, 2),
      text('潜航范围', '从水面到 4000 米', 143, 41, { x: column.x + 49, width: 400, fontSize: 18, lineHeight: 1.3, color: mint }),
      text('主标题', '深蓝之下', 205, 110, { fontSize: 83, fontFamily: serif, color: ink, lineHeight: 1.16 }),
      text('潜航问题', '阳光照不到的地方，\n生命怎样继续？', 333, 111, { fontSize: 33, fontFamily: serif, lineHeight: 1.28, color: ink }),
      paragraph('表层生产', '浮游植物在表层用光把无机碳变成有机物，供许多海洋食物网利用。再往下，光照会减弱，其中一部分有机物还能到达深处。', 482, 128),
      rule('航线说明分隔', column.x, 650, column.width),
      note('组合航线说明', '本作串联多个地点。4000 米是组合航线的终点；科考影像另标地点与真实深度。', 672),
      credit('开场影像身份', '近海表面 · 情境影像', 755, 26),
    ],
  },
  {
    id: 'fish', name: '暮光｜同一条鱼的两面', title: '从下方看，鱼可能会消失。', depth: 600,
    nextLabel: '继续下潜，读压力', widget: 'fish', sourceKeys: ['light', 'colour', 'luminosity'],
    objects: [
      ...header('暮光带 · 航线约 600 米', '从下方看，\n鱼可能会消失。'),
      paragraph('反照明的条件', '仰头看，微弱的天光仍会勾出鱼的暗影。绕到腹侧，调节鱼腹发光，找出轮廓最难辨认的一刻。', 304, 103),
      note('反射与荧光', '海水较快吸收红光，深处的红色身体因缺少可反射的红光而显暗。生物可凭化学反应发光，荧光则需要外来光激发。', 422, 83),
      credit('示意影像身份', '鱼体、发光器官与亮度均为解释示意。', 755, 28),
    ],
  },
  {
    id: 'pressure', name: '暗海边缘｜水从每一面压来', title: '越往下，水从每一面压来。', depth: 1100,
    nextLabel: '追踪一粒海洋雪', widget: 'pressure', sourceKeys: ['pressure', 'light'],
    objects: [
      ...header('暗海边缘 · 航线约 1100 米', '越往下，\n水从每一面压来。', 48),
      paragraph('压力与深度', '海水每深约 10 米，水压增加约一个大气压。许多深海动物身体含水多、充气空腔少，细胞膜和蛋白质也需要适应。', 307, 128),
      text('终点压力量级', '约 40 MPa', 443, 73, { fontSize: 48, fontFamily: serif, color: pale, lineHeight: 1.12 }),
      note('静水压模型边界', '4000 米处总压约为海面大气压的 400 倍。读数采用固定海水密度的近似模型。', 727, 70),
      credit('光区边界', '约 200 米与 1000 米是常用光照分区。透明度与季节会改变实际边界。', 755, 42),
    ],
  },
  {
    id: 'snow', name: '暗海｜追踪海洋雪', title: '一粒雪，带来什么？', depth: 1700,
    nextLabel: '见另一条食物路线', widget: 'snow', sourceKeys: ['snow'],
    objects: [
      ...header('暗海 · 航线约 1700 米', '一粒雪，\n带来什么？'),
      paragraph('海洋雪的来处', '残体、排泄物和微生物等聚成海洋雪。它们把一部分表层生产的有机物带向深处，进入深海食物网。', 309, 108),
      note('分流观察任务', '在观测窗或控制区锁定一粒。比较三个条件下，这一粒颗粒会走向哪里。', 431, 62),
      credit('海洋雪模型边界', '路径为定性示意。粒径、水流、摄食和分解都会改变化合物向下输送的量。', 755, 40),
    ],
  },
  {
    id: 'vent', name: '热液｜穿过海底岩缝', title: '岩缝里涌出另一种可能。', depth: 3150,
    nextLabel: '对照真实羽流', widget: 'vent', sourceKeys: ['cycle'],
    objects: [
      ...header('近海底 · 热液循环示意', '岩缝里涌出\n另一种可能。'),
      paragraph('海水的来回路径', '冷海水沿岩缝下渗，受热并与岩石反应。热液回到海底，和冷海水混合，析出的细小矿物颗粒形成羽流。', 304, 113),
      note('热液跟流指引', '依次跟随下渗、受热和混合，观察水路转向、矿物颗粒在哪里出现。', 436, 62),
      credit('热液模型边界', '示意只呈现过程。特定地质条件才会形成热液喷口。', 755, 38),
    ],
  },
  {
    id: 'smoker', name: '档案｜一座真实的黑烟囱', title: '羽流从烟囱顶涌出。', depth: 3290,
    nextLabel: '沿热液追到共生', widget: 'smoker', sourceKeys: ['vent'],
    objects: [
      media('image', 'vent', 'NOAA 原始照片 · 马里亚纳黑烟囱'),
      credit('黑烟囱影像身份', '马里亚纳弧后盆地 · 2016 年 5 月 · 海底区域约 3290 米\nNOAA Ocean Exploration · 2016 Deepwater Exploration of the Marianas'),
      ...header('NOAA 档案 · 黑烟囱', '羽流从烟囱\n顶涌出。'),
      paragraph('羽流与矿物', '现在把模拟和照片对齐。沿着烟囱向上看，深色羽流勾勒出热液和冷海水相遇的区域。', 305, 103),
      text('喷口温度', '339℃', 422, 80, { fontSize: 57, fontFamily: serif, color: pale, lineHeight: 1.12 }),
      note('温度的测量对象', '档案所记录的喷口流体为 339 ℃，周围海水约 2 ℃。', 512, 64),
      rule('证据操作分隔', column.x, 590, column.width),
    ],
  },
  {
    id: 'worms', name: '管虫｜地质如何接到食物网', title: '管虫身里，另有生产者。', depth: 3480,
    nextLabel: '打开真实的深海录像', widget: 'worms', sourceKeys: ['worms', 'production'],
    objects: [
      media('image', 'worms', 'NOAA 原始照片 · Tempus Fugit 管虫群落'),
      credit('管虫群落影像身份', 'Tempus Fugit 热液区 · 2011 年 · 探测区域约 2560 米\nNOAA Ocean Exploration · Galápagos Rift Expedition 2011'),
      ...header('NOAA 档案 · 热泉群落', '管虫身里，\n另有生产者。'),
      paragraph('成体巨型管虫的共生', '成体巨型管虫没有口和完整的消化道。体内的共生微生物能生产有机物，为宿主供给营养。', 301, 108),
      rule('生产路径分隔', column.x, 426, column.width),
      subhead('生产路径标题 · 来自表层', '来自表层', 445),
      note('光合作用的路径', '光能 → 浮游植物生产有机物 → 一部分随海洋雪下沉', 483, 54),
      subhead('生产路径标题 · 当地生产', '当地生产', 548),
      note('化能合成的路径', '微生物用化学反应释放的能量将无机碳转成有机物。在这个例子中，海水带来的氧参与反应。', 586, 80),
      note('照片的证据边界', '照片说明聚集位置。营养关系仍需要生理数据和样本证据。', 716, 58),
    ],
  },
  {
    id: 'crossota', name: '档案｜深海里的真实光色', title: '镜头里的红光，从哪里来？', depth: 3700,
    nextLabel: '看看潜器怎样观测', widget: 'crossota', sourceKeys: ['crossota'],
    objects: [
      media('video', 'crossota', 'NOAA 原始视频选段 · Crossota 属水母', archiveFrame, 'crossotaPoster'),
      media('image', 'crossotaStill', 'NOAA 原始照片 · Crossota 属水母', { x: 38, y: 610, width: 176, height: 99 }),
      text('水母档案身份', 'Enigma Seamount · 2016 年 4 月 24 日 · 约 3700 米\nNOAA Ocean Exploration · 约 11 秒无声实录选段', 625, 74, { x: 240, width: 545, fontSize: 17, lineHeight: 1.42, color: muted }),
      ...header('NOAA 档案 · Crossota 水母', '镜头里的红光，\n从哪里来？', 49),
      paragraph('观察水母姿态', '播放短片，留意触手和伞缘。画面里的红色来自潜器灯照亮后返回镜头的光。', 303, 110),
      rule('证据问题分隔', column.x, 436, column.width),
      subhead('回望观测条件', '从轮廓到证据', 464),
      paragraph('潜器照明影响观测', '视频能记录水母的位置和动作。要判断它能否自己发光，科学家还需要控制照明，再用低照度相机比较。', 510, 132),
    ],
  },
  {
    id: 'rov', name: '档案｜一个镜头能证明什么', title: '灯照得到，数据也要跟上。', depth: 4000,
    nextLabel: '汇总我的观测手记', widget: 'rov', sourceKeys: ['rov'],
    objects: [
      media('image', 'rov', 'NOAA 原始照片 · Deep Discoverer 照亮断层壁'),
      credit('潜器影像身份', 'Deep Discoverer · 真实拍摄深度 4755 米\nNOAA Ocean Exploration · 2025 Beyond the Blue'),
      ...header('NOAA 档案 · Deep Discoverer', '灯照得到，\n数据也要跟上。', 49),
      paragraph('潜器可测与可收集', '潜器用灯和相机定位海底目标，用传感器记录温度、压力及化学条件，还能收集样本。', 307, 108),
      rule('现场记录分隔', column.x, 440, column.width),
      subhead('档案和路线的区分', '航线终点是 4000 米', 464),
      paragraph('真实档案 4755 米', '这张断层壁档案拍摄于 4755 米。它来自另一趟航次，与潜航路线一同说明我们能怎样在深海观测。', 510, 133),
    ],
  },
  {
    id: 'evidence', name: '手记｜让解释接受检验', title: '镜头到这里，解释从这里开始。', depth: 4000,
    nextLabel: '回到水面', widget: 'evidence', sourceKeys: Object.keys(sources),
    objects: [
      ...header('航线终点 · 4000 米', '镜头到这里，\n解释从这里开始。', 47),
      paragraph('证据判断', '回顾你的鱼腹对照、海洋雪去向和真实羽流标记。要知道管虫的有机物从哪里来，下一步该测什么？', 302, 113),
      rule('证据选择分隔', column.x, 437, column.width),
      text('手记区标题', '观测手记', 149, 62, { x: 61, width: 650, fontSize: 40, fontFamily: serif, color: ink, lineHeight: 1.15 }),
      text('手记区说明', '回看本次潜航中，你亲自比较过的现象。', 230, 43, { x: 64, width: 670, fontSize: 18, color: muted, lineHeight: 1.38 }),
      rule('手记区分隔', 63, 292, 696),
      note('回带三问', '它在什么条件下生活？能量与物质从哪里来？已有证据能说明什么？', 744, 66),
    ],
  },
];
