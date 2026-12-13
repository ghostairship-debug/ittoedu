export const canvas = { width: 1600, height: 900 };
export const projectTitle = '深蓝之下 · 一次 4000 米的下潜';

export const files = {
  hero: 'hero-surface.jpg',
  vent: 'vent-black-smoker-noaa.jpg',
  worms: 'tubeworms-tempus-fugit-noaa.jpg',
  rov: 'rov-deep-discoverer-noaa.jpg',
  crossotaStill: 'jellyfish-crossota-noaa.jpg',
  crossotaVideo: 'jellyfish-crossota-loop.mp4',
  crossotaPoster: 'jellyfish-crossota-poster.jpg',
};
export const graphics = {};

const white = '#f4eee0';
const soft = '#c7d7da';
const muted = '#a5bfca';
const teal = '#a0ded3';
const amber = '#f0c999';
const line = '#608794';
const fontFamily = 'Blue Descent Sans';
const serif = 'Blue Descent Serif';

function text(text, x, y, width, height, fontSize, appearance = {}) {
  return {
    type: 'text', text, label: text.replaceAll('\n', ' · ').slice(0, 65), x, y, width, height,
    appearance: { fontFamily, fontSize, color: white, lineHeight: 1.35, ...appearance },
  };
}

function headline(value, x = 84, y = 157, width = 650, fontSize = 60) {
  const height = Math.ceil(fontSize * (value.split('\n').length * 1.21 + 0.18));
  return text(value, x, y, width, height, fontSize, { fontFamily: serif, lineHeight: 1.2 });
}

function paragraph(value, y, { x = 87, width = 590, size = 29, height = 104, color = soft } = {}) {
  return text(value, x, y, width, height, size, { color, lineHeight: 1.53 });
}

function caption(value, x = 87, y = 744, width = 1440, height = 51) {
  return text(value, x, y, width, height, 20, { color: muted, lineHeight: 1.4 });
}

function shape(x, y, width, height, fill = line, opacity = 0.55) {
  return { type: 'shape', x, y, width, height, fill, opacity };
}

function header(left, right = '') {
  return [
    text(left, 86, 49, 875, 34, 22, { color: teal, letterSpacing: 1 }),
    text(right, 988, 49, 522, 34, 21, { color: muted, align: 'right' }),
    shape(86, 99, 1424, 1),
  ];
}

function image(key, label, x, y, width, height, fit = 'cover') {
  return { type: 'image', key, label, x, y, width, height, fit };
}

function program(key, label, x, y, width, height) {
  return { type: 'program', key, label, x, y, width, height };
}

function hotspot(key, label) {
  return { type: 'hotspot', key, label, x: 760, y: 126, width: 750, height: 609 };
}

function button(label, to, x, y, width) {
  return {
    ...text(label, x, y, width, 71, 26, {
      color: white, backgroundColor: '#102937', backgroundOpacity: 0.93, borderColor: '#587c86',
      borderOpacity: 1, borderWidth: 1, padding: 15, verticalAlign: 'middle', lineHeight: 1.2,
    }),
    to,
  };
}

export const scenes = [
  {
    key: 'opening', name: '01 · 深蓝之下', chapter: '出发', depth: 0, depthLabel: '0 m · 海面', nextLabel: '开始下潜 →',
    objects: [
      image('hero', '海面光束与潜器 · 情境插画', 790, 159, 720, 482),
      ...header('A JOURNEY BENEATH THE BLUE', '科学解释特稿 · 约 20 分钟'),
      headline('深蓝之下', 79, 221, 710, 121),
      paragraph('一次 4000 米的下潜', 382, { width: 678, size: 39, height: 72, color: white }),
      shape(87, 490, 86, 2, amber, 1),
      paragraph('阳光照不到的地方，\n生命怎样继续？', 529, { width: 650, size: 37, height: 137 }),
      caption('由真实研究串成的假想旅程。', 87, 734, 650),
      caption('情境插画 · 非科考实录', 790, 662, 720),
    ],
  },
  {
    key: 'route', name: '02 · 下潜航线', chapter: '出发', depth: 30, depthLabel: '航线总览', nextLabel: '从阳光出发 →',
    objects: [
      ...header('航线 / ROUTE', '五段旅程 · 可选择章节回访'),
      headline('带着一个问题，向下。', 84, 131, 1410, 66),
      program('route', '下潜航线 · 五个正式章节入口', 86, 234, 1424, 535),
    ],
  },
  {
    key: 'producers', name: '03 · 表层的生产者', chapter: '01 · 光与可见性', depth: 60, depthLabel: '阳光区', nextLabel: '进入暮光带 →',
    objects: [
      ...header('阳光区 / 表层的生产者', '表层—约 200 米'),
      headline('海洋的食物，\n从微小生命开始。'),
      paragraph('浮游植物利用阳光，把二氧化碳等原料转变成有机物。', 354),
      shape(87, 486, 90, 1),
      paragraph('一部分成为自己的身体，\n一部分沿食物网继续传递。', 530, { color: white }),
      program('plankton', '浮游植物 · 生产关系示意', 774, 176, 719, 532),
      caption('有机物是构成生物身体、能被生命利用的含碳物质。来源 · NOAA'),
    ],
  },
  {
    key: 'twilight', name: '04 · 进入暮光带', chapter: '01 · 光与可见性', depth: 200, depthLabel: '约 200 m · 暮光带', nextLabel: '观察颜色变化 →',
    objects: [
      ...header('光照分区 / 进入暮光带', '深度只是近似边界'),
      headline('光还在，生产食物已经变难。', 84, 152, 1426, 65),
      paragraph('约 200 米以下可能仍有微光，但通常不足以支持当地的光合作用。', 271, { width: 1320, size: 32, height: 75 }),
      program('zones', '三种光照环境 · 分区示意', 86, 393, 1424, 326),
      caption('水体透明度、太阳高度与季节会改变边界。分区图非等比例实测剖面。来源 · NOAA / NASA'),
    ],
  },
  {
    key: 'colour', name: '05 · 红色如何隐藏', chapter: '01 · 光与可见性', depth: 500, depthLabel: '暮光带 · 照明实验', nextLabel: '换一个观察方向 →',
    objects: [
      ...header('暮光带 / 照明实验', '解释示意 · 约 500 米'),
      headline('红色，\n也能藏进黑暗。'),
      paragraph('红色身体需要有红光可以反射。海水较快吸收红光，红色身体可能因此显得很暗。', 353, { height: 143 }),
      shape(87, 519, 75, 2, amber, 1),
      paragraph('移动观察光，看同一物体的颜色与轮廓。再对照白光与偏蓝的环境光。', 555, { height: 132, color: white }),
      hotspot('light', '观察光 · 移动照明与比较'),
      caption('只改变照明，物体本身保持不变。来源 · NOAA'),
    ],
  },
  {
    key: 'counterlight', name: '06 · 发光也能伪装', chapter: '01 · 光与可见性', depth: 700, depthLabel: '暮光带 · 反照明', nextLabel: '进入更深的黑暗 →',
    objects: [
      ...header('暮光带 / 向上观察', '解释示意 · 约 700 米'),
      headline('点亮腹部，\n削弱自己的影子。'),
      paragraph('从下方看，身体挡住上方微光，会留下暗影。一些鱼用腹部发光匹配背景。', 353, { height: 143 }),
      shape(87, 519, 75, 2, amber, 1),
      paragraph('调整腹部亮度。看看哪个亮度下，轮廓最难分辨。', 555, { height: 117, color: white }),
      hotspot('counterlight', '反照明 · 腹部亮度'),
      caption('以斧头鱼等动物的反照明机制为依据；体形与亮度为示意。来源 · WHOI'),
    ],
  },
  {
    key: 'bioluminescence', name: '07 · 生命自己点灯', chapter: '01 · 光与可见性', depth: 1000, depthLabel: '约 1000 m · 无光带', nextLabel: '继续下潜，感受压力 →',
    objects: [
      ...header('无光带 / 生物发光', '解释示意 · 约 1000 米'),
      headline('黑暗之中，\n生命可以点灯。'),
      paragraph('生物或其共生微生物，可以通过化学反应产生光。', 353),
      paragraph('光可能用于诱捕、干扰或交流。一次闪光的用途，仍需研究。', 503, { height: 129, color: white }),
      caption('荧光需要外来光激发。光场为解释示意，非实录。来源 · WHOI / MBARI'),
    ],
  },
  {
    key: 'pressure', name: '08 · 水的压力', chapter: '02 · 压力与身体', depth: 1500, depthLabel: '压力实验 · 模型可调', nextLabel: '看看身体怎样适应 →',
    objects: [
      ...header('压力 / 头顶的水', '静水压模型 · 可调整深度'),
      headline('越往下，\n水从每一面压来。'),
      paragraph('深度每增加约 10 米，\n水压增加约 1 个大气压。', 340),
      text('约 40 MPa', 84, 472, 630, 109, 74, { color: amber, fontFamily: serif }),
      paragraph('4000 米处的总压约为海面大气压的 400 倍。', 593, { height: 111, size: 27 }),
      program('pressure', '压力与深度 · 可调静水压模型', 731, 163, 779, 552),
      caption('模型深度只改变实验读数。数值为量级近似。事实与计算 · NOAA / 静水压公式'),
    ],
  },
  {
    key: 'adaptation', name: '09 · 柔软与耐压', chapter: '02 · 压力与身体', depth: 1800, depthLabel: '身体适应', nextLabel: '追踪一场海洋雪 →',
    objects: [
      ...header('身体 / 适应不同压力', '结构与生化'),
      headline('柔软的身体，\n也能适应高压。'),
      paragraph('含水组织不容易被压缩。', 344, { height: 60 }),
      shape(87, 424, 611, 1),
      paragraph('许多深海动物少有充气空腔。', 452, { height: 62 }),
      shape(87, 532, 611, 1),
      paragraph('细胞膜与蛋白质也需要\n适应当地压力。', 558, { width: 611 }),
      program('adaptation', '含水组织 · 压力与结构示意', 803, 168, 674, 537),
      caption('少含气空腔只解释部分机械效应。部分动物仍有鱼鳔，减压也可能造成损伤。来源 · NOAA / Smithsonian'),
    ],
  },
  {
    key: 'snow', name: '10 · 深海的雪', chapter: '03 · 来自上方的食物', depth: 2000, depthLabel: '约 2000 m · 物质沉降', nextLabel: '食物怎样抵达深处 →',
    objects: [
      ...header('有机物 / 海洋雪', '解释示意 · 约 2000 米'),
      headline('深海，\n也会下雪。', 84, 157, 650, 69),
      paragraph('残体、排泄物与微生物，\n聚成缓缓下沉的有机颗粒。', 369, { height: 123 }),
      shape(87, 519, 75, 2, amber, 1),
      paragraph('暂停观察，选一粒，再继续。\n阳光没有照下来，食物可以下来。', 555, { height: 142, color: white }),
      hotspot('snow', '海洋雪 · 暂停、选择与追踪'),
      caption('颗粒的形态、速度和密度为解释性示意。来源 · NOAA'),
    ],
  },
  {
    key: 'consumption', name: '11 · 沿途的食物网', chapter: '03 · 来自上方的食物', depth: 3000, depthLabel: '约 3000 m · 沿途利用', nextLabel: '停下来，看一段实录 →',
    objects: [
      ...header('有机物 / 在下沉途中', '解释示意 · 约 3000 米'),
      headline('不是每一粒雪，\n都能到达海底。'),
      paragraph('颗粒在途中被动物摄食，\n也被微生物分解。', 353, { height: 107 }),
      shape(87, 492, 75, 2, amber, 1),
      paragraph('最后抵达深处的分量，也取决于上方生产、沿途消耗和水流。', 527, { height: 137, color: white }),
      hotspot('sinking', '海洋雪 · 沿途分流'),
      caption('图示不设全球统一的剩余比例。真实通量随地点与条件变化。来源 · NOAA / WHOI'),
    ],
  },
  {
    key: 'crossota', name: '12 · 3700 米的相遇', chapter: '03 · 真实科考档案', depth: 3700, depthLabel: '真实档案 · 约 3700 m', nextLabel: '回到假想下潜 →',
    objects: [
      ...header('档案 / 一次真实相遇', 'NOAA · 2016.04.24 · 马里亚纳'),
      headline('一只水母，\n悬停在深处。'),
      paragraph('Crossota 属水母将长短触手伸向周围水体。停下来，观察它的姿态。', 335, { height: 99 }),
      paragraph('亮丽的颜色来自潜器照明。这段影像不能证明它正在自发光。', 449, { height: 99, color: white }),
      image('crossotaStill', 'Crossota 水母 · NOAA 科考照片', 87, 585, 237, 150, 'contain'),
      caption('照片与短片均为 NOAA 马里亚纳探测影像。', 352, 606, 320, 89),
      { type: 'video', key: 'crossotaVideo', poster: 'crossotaPoster', label: 'Crossota · NOAA 科考短片', x: 760, y: 181, width: 750, height: 422, fit: 'contain' },
      caption('2016 年马里亚纳探索 · 约 3700 米 · 11 秒静音短片', 760, 630, 750, 60),
    ],
  },
  {
    key: 'arrival', name: '13 · 抵达 4000 米', chapter: '04 · 海底的生产者', depth: 4000, depthLabel: '假想终点 · 4000 m', nextLabel: '研究真实的黑烟囱 →',
    objects: [
      ...header('海底 / 这次旅程的终点', '情境示意 · 非现场记录'),
      text('4000', 73, 181, 788, 244, 200, { fontFamily: serif, lineHeight: 1.05, letterSpacing: -5 }),
      text('米', 621, 342, 140, 71, 48, { color: teal }),
      headline('不是海洋的尽头。', 86, 428, 871, 60),
      paragraph('这次假想下潜到一处热液环境。只有特定地质条件下，才会形成热液喷口。', 570, { width: 760, height: 112, color: white }),
      caption('接下来借不同海域的真实档案，看看热液怎样与生命相连。'),
    ],
  },
  {
    key: 'vents', name: '14 · 黑烟从哪里来', chapter: '04 · 真实热液档案', depth: 4000, depthLabel: '档案地点 · 约 3290 m', nextLabel: '追问食物的真正起点 →',
    objects: [
      ...header('档案 / 黑烟囱', 'NOAA · 2016 · 马里亚纳'),
      headline('黑烟，\n是矿物的析出。'),
      paragraph('海水进入裂隙，受热并与岩石反应。热液返回海底，与冷海水混合，矿物析出。', 337, { height: 136 }),
      shape(86, 510, 601, 1),
      text('339°C', 84, 535, 392, 115, 83, { color: amber, fontFamily: serif, lineHeight: 1.13 }),
      caption('此次测得的喷口流体温度。', 87, 651, 600, 55),
      image('vent', '马里亚纳黑烟囱 · NOAA 科考照片', 760, 169, 750, 477),
      caption('照片所在海底约 3290 米。羽流不是燃烧烟雾，339°C 也不是周围海水或动物体温。', 760, 670, 750, 91),
    ],
  },
  {
    key: 'chemosynthesis', name: '15 · 化学能怎样变成食物', chapter: '04 · 海底的生产者', depth: 4000, depthLabel: '机制 · 化能合成', nextLabel: '看见一段共生关系 →',
    objects: [
      ...header('化能合成 / 微生物是生产者', '以硫化物氧化为例'),
      headline('把化学反应，接到食物网。', 84, 151, 1420, 65),
      paragraph('一些微生物利用化学反应释放的能量，把无机碳转变成有机物。', 268, { width: 1390, height: 67, size: 32 }),
      program('chemistry', '化能合成 · 能量与碳源示意', 86, 367, 1424, 346),
      caption('热液本身不是现成食物；能量、反应物和碳源都要经过生产者的代谢。来源 · NOAA / WHOI'),
    ],
  },
  {
    key: 'symbiosis', name: '16 · 请进身体的生产者', chapter: '04 · 真实共生案例', depth: 4000, depthLabel: '档案地点 · 约 2560 m', nextLabel: '并看两条食物路线 →',
    objects: [
      ...header('档案 / 管虫与共生细菌', 'NOAA · 2011 · Galápagos Rift'),
      image('worms', 'Tempus Fugit 管虫群落 · NOAA 科考照片', 86, 163, 670, 520),
      caption('Tempus Fugit 热液区 · 探测区域约 2560 米', 86, 710, 670, 73),
      headline('把生产者，\n请进身体里。', 816, 173, 694, 61),
      paragraph('巨型管虫 Riftia pachyptila 的成体没有口与完整的消化道。', 344, { x: 818, width: 686, height: 107 }),
      paragraph('体内的共生细菌进行化能合成，为它提供营养。', 466, { x: 818, width: 686, height: 91, color: white }),
      program('symbiosis', '巨型管虫与共生细菌 · 双向交换', 815, 590, 677, 161),
    ],
  },
  {
    key: 'energy', name: '17 · 两条路线相遇', chapter: '04 · 理解能量来源', depth: 4000, depthLabel: '回望 · 能量与物质', nextLabel: '把观察变成证据 →',
    objects: [
      ...header('能量 / 两条生产路线', '阳光照不到，生命怎样继续？'),
      headline('黑暗中，两条路线相遇。', 84, 150, 1420, 65),
      program('routes', '表层输送与当地化能合成 · 两条联系', 86, 281, 1424, 397),
      paragraph('化能合成可不由当地的阳光直接驱动。本例仍利用了海水中的氧，不能据此说整个生态系统与太阳无关。', 700, { width: 1410, size: 25, height: 86 }),
    ],
  },
  {
    key: 'evidence', name: '18 · 从镜头到证据', chapter: '05 · 观察与解释', depth: 4000, depthLabel: '科考档案 · 4755 m', nextLabel: '带着问题返航 →',
    objects: [
      ...header('证据 / 影像能告诉我们什么', '判断示例 · 非右图现场记录'),
      headline('镜头拍到了什么？', 84, 142, 1420, 66),
      paragraph('从三句话中，找出观察、解释与可研究的问题。', 255, { width: 676, size: 28, height: 92 }),
      button('“动物停在喷口附近。”', '#observation', 87, 370, 620),
      button('“它一定是在取暖。”', '#interpretation', 87, 462, 620),
      button('“营养有多少来自共生细菌？”', '#question', 87, 554, 620),
      paragraph('传感器、样本与重复观察，\n帮助检验影像之外的解释。', 664, { width: 620, size: 25, height: 94 }),
      image('rov', 'Deep Discoverer 与断层壁 · NOAA 科考照片', 760, 260, 750, 326),
      caption('研究工具档案 · Deep Discoverer · 2025 · 4755 米 · NOAA', 760, 601, 750, 55),
    ],
    states: [
      { key: 'observation', name: '观察', objects: [shape(87, 370, 5, 71, teal, 1), paragraph('这是观察。位置与行为来自影像。记录时还应保留时间、地点和拍摄条件。', 671, { x: 760, width: 750, size: 25, height: 102, color: teal })] },
      { key: 'interpretation', name: '解释', objects: [shape(87, 462, 5, 71, amber, 1), paragraph('“一定”超出了证据。停在附近不等于为了取暖，还需要环境测量和比较。', 671, { x: 760, width: 750, size: 25, height: 102, color: amber })] },
      { key: 'question', name: '可研究的问题', objects: [shape(87, 554, 5, 71, teal, 1), paragraph('这是可研究的问题。用样本、代谢分析和重复观察进一步研究营养来源。', 671, { x: 760, width: 750, size: 25, height: 102, color: teal })] },
    ],
    initial: 'observation',
  },
  {
    key: 'return', name: '19 · 带回海面的问题', chapter: '返航', depth: 0, depthLabel: '返回海面', nextLabel: '查看资料与出处 →',
    objects: [
      ...header('RETURN / 带着问题返航', '情境示意 · 压缩了上浮时间'),
      headline('把问题，\n带回海面。', 80, 177, 887, 99),
      paragraph('陌生的形态，放回它真正的环境里，\n就开始有了可理解的原因。', 513, { width: 881, size: 34, height: 135, color: white }),
      paragraph('它在什么条件下生活？', 279, { x: 1000, width: 509, height: 77 }),
      shape(1000, 377, 510, 1),
      paragraph('能量与物质从哪里来？', 411, { x: 1000, width: 509, height: 77 }),
      shape(1000, 509, 510, 1),
      paragraph('证据足够解释到哪一步？', 543, { x: 1000, width: 509, height: 77 }),
      caption('这是一段假想下潜。真实影像来自各自标注的航次。'),
    ],
  },
  {
    key: 'sources', name: '20 · 资料与素材出处', chapter: '资料', depth: 0, depthLabel: '证据与致谢', nextLabel: '返回开场 ↺',
    objects: [
      ...header('SOURCES / 资料与素材', '链接需联网 · 演示主体可离线观看'),
      headline('让每一份惊奇，都有出处。', 84, 143, 1410, 63),
      program('sources', '研究、档案与许可 · 原有 29 条来源链接', 86, 250, 1424, 538),
    ],
  },
];
