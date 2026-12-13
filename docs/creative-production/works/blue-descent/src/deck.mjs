export const canvas={width:1600,height:900};
export const projectTitle='深蓝之下 · 一次4000米的下潜';
export const fontFamily='Noto Sans SC';
const C={white:'#f2eee4',soft:'#b7cbd6',dim:'#8fb0bf',aqua:'#8bd9d1',gold:'#efc187',line:'#345665',ink:'#04111d'};
const txt=(text,x,y,width,height,size=32,appearance={})=>({type:'text',text,label:text.replace(/\n/g,' · ').slice(0,65),x,y,width,height,appearance:{fontFamily,fontSize:size,color:C.white,lineHeight:1.5,...appearance}});
const title=(text,x=82,y=150,width=1380,size=70,height)=>({...txt(text,x,y,width,height??Math.ceil(size*(text.split('\n').length*1.22+.18)),size,{bold:true,lineHeight:1.18,letterSpacing:-1}),entrance:true});
const body=(text,x,y,width,height,size=32,appearance={})=>txt(text,x,y,width,height,size,{color:C.soft,lineHeight:1.56,...appearance});
const note=(text,x=84,y=758,width=1430)=>txt(text,x,y,width,52,19,{color:C.dim,lineHeight:1.35});
const shape=(x,y,width,height,fill=C.line,opacity=1)=>({type:'shape',x,y,width,height,fill,opacity});
const pic=(key,x,y,width,height,fit='cover')=>({type:'image',key,x,y,width,height,fit});
const graphic=(key,x,y,width,height)=>({type:'graphic',key,x,y,width,height,fit:'stretch'});
const program=(key,label,x,y,width,height)=>({type:'program',key,label,x,y,width,height});
const header=(left,right='')=>[txt(left,84,45,960,40,21,{color:C.aqua,letterSpacing:1.4}),txt(right,1060,45,455,40,20,{color:C.dim,align:'right'}),shape(84,99,1432,1,C.line,.85)];
const photoHeader=(left,right)=>header(left,right).map(o=>o.type==='text'?{...o,appearance:{...o.appearance,color:'#e1ede8',shadows:[{x:0,y:1,blur:8,color:'#02121f'}]}}:o);
const rule=(y,x=84,w=520)=>shape(x,y,w,1,C.line,.8);
const num=(n,x,y,w=300,size=112,color=C.white)=>txt(n,x,y,w,Math.ceil(size*1.2),size,{fontFamily:'Noto Sans SC',color,lineHeight:1.05,letterSpacing:-3});
const btn=(label,x,y,w,h,to)=>({...txt(label,x,y,w,h,28,{color:C.white,backgroundColor:'#102b3c',backgroundOpacity:.9,borderColor:'#567d88',borderOpacity:1,borderWidth:1,padding:16,lineHeight:1.5,verticalAlign:'middle'}),to});

export const scenes=[
 {key:'opening',name:'01 · 深蓝之下',chapter:'出发',depth:0,depthLabel:'0 m · 海面',nextLabel:'开始下潜　→',objects:[
  pic('hero',0,0,1600,900),graphic('coverShade',0,0,1600,900),program('surface','海面光束 · 情境动效',0,0,1600,810),
  ...photoHeader('A JOURNEY BENEATH THE BLUE','科学解释特稿 · 约20分钟'),
  txt('深蓝之下',79,211,1060,203,150,{fontFamily:'Noto Serif SC',lineHeight:1.12,letterSpacing:2}),
  txt('一次 4000 米的下潜',88,431,1000,81,54,{lineHeight:1.3,letterSpacing:2}),
  shape(90,555,55,3,C.gold),body('阳光照不到的地方，\n生命怎样继续？',88,590,760,132,37,{color:'#e0e9e5',lineHeight:1.6}),
  note('基于真实研究的假想旅程 · 开场为原创情境图，非科考实录。',89,767,1200),
 ]},
 {key:'route',name:'02 · 下潜航线',chapter:'出发',depth:30,depthLabel:'航线总览',nextLabel:'从阳光出发　→',objects:[
  ...header('航线 / ROUTE','五段旅程 · 可点击章节回访'),title('带着一个问题，向下。',84,144,1400,72),
  program('route','下潜航线 · 章节入口',78,245,1435,530),
 ]},
 {key:'producers',name:'03 · 表层的生产者',chapter:'01 · 光与可见性',depth:60,depthLabel:'阳光区',nextLabel:'进入暮光带　→',objects:[
  ...header('01 / 光与可见性','表层—约200 m'),
  title('海洋的食物，\n从微小生命开始。',82,169,710,68),
  body('浮游植物利用阳光，把二氧化碳等原料转变成有机物。',86,370,590,148,33),
  rule(546),body('一部分成为自己的身体，\n一部分沿食物网继续传递。',86,576,590,143,33),
  program('plankton','浮游植物 · 生产关系示意',715,157,820,585),
  note('事实依据：NOAA · What are phytoplankton?　　有机物：构成生物身体、可被生命利用的含碳物质。'),
 ]},
 {key:'twilight',name:'04 · 进入暮光带',chapter:'01 · 光与可见性',depth:200,depthLabel:'约200 m · 暮光带',nextLabel:'观察颜色变化　→',objects:[
  ...header('02 / 光的边界','深度分区是约数'),title('光还在，生产食物已经变难。',83,151,1440,68),
  body('约200米以下可能仍有微光，但通常不足以支持当地的光合作用。',87,254,1405,67,33),
  program('zones','三种光照环境 · 分区示意',85,367,1420,351),
  note('水体透明度、太阳高度与季节会改变边界；图示为教学分区，非等比例实测剖面。来源：NOAA / NASA。'),
 ]},
 {key:'colour',name:'05 · 红色如何隐藏',chapter:'01 · 光与可见性',depth:500,depthLabel:'暮光带 · 照明实验',nextLabel:'换一个观察方向　→',objects:[
  ...header('03 / 颜色依赖照明','实验 · 改变光，不改变物体'),title('红色，\n也能藏进黑暗。',82,164,610,71),
  body('红色物体需要有红光可反射。\n海水较快吸收红光。\n缺少红光，红色身体可能显得很暗。',87,370,530,202,32),
  rule(617),body('潜器的白光灯，会把那些颜色\n重新照出来。',87,645,530,96,30),
  program('colour','红光分量与物体外观',661,184,853,557),
  note('来源：NOAA · Why are so many deep-sea animals red in color?'),
 ]},
 {key:'counterlight',name:'06 · 发光也能伪装',chapter:'01 · 光与可见性',depth:700,depthLabel:'暮光带 · 反照明',nextLabel:'进入更深的黑暗　→',objects:[
  ...header('04 / 换一个观察位置','实验 · 从下方向上看'),title('点亮腹部，\n削弱自己的影子。',82,165,575,64),
  body('身体挡住上方微光，会留下暗影。\n一些鱼用腹部发光匹配背景，\n让剪影不那么明显。',86,361,495,211,31),
  rule(607,84,478),body('这种“反照明”，依赖上方\n仍然存在的微弱背景光。',86,638,495,103,30),
  program('counterlight','腹部反照明 · 亮度匹配',624,172,892,584),
  note('以斧头鱼等动物的反照明机制为依据；体形与亮度关系为示意。来源：WHOI。'),
 ]},
 {key:'bioluminescence',name:'07 · 生命自己点灯',chapter:'01 · 光与可见性',depth:1000,depthLabel:'约1000 m · 无光带',nextLabel:'继续下潜，感受压力　→',objects:[
  ...header('05 / 太阳光退场','生物发光 · 概念解释'),title('黑暗之中，\n生命可以点灯。',82,169,680,70),
  body('生物或其共生微生物，可以通过化学反应产生光。',87,377,580,135,33),
  rule(541,84,546),body('光可能用于诱捕、干扰或交流；\n一次闪光的用途，仍需研究。',87,570,580,120,31),
  program('glow','化学发光 · 概念光场',730,152,784,579),
  note('生物发光与荧光不同：荧光需要外来光激发。此页为解释性光场，非某次生物发光实录。来源：WHOI / MBARI。'),
 ]},
 {key:'pressure',name:'08 · 水的压力',chapter:'02 · 压力与身体',depth:1500,depthLabel:'压力实验 · 模型可调',nextLabel:'看看身体怎样适应　→',objects:[
  ...header('06 / 头顶的水','调整右侧深度，观察总压'),title('越往下，\n水从每一面压来。',82,172,640,66),
  body('深度每增加约10米，\n水压增加约1个大气压。',87,375,515,133,33),
  rule(553,84,485),body('到4000米，总压约40 MPa，\n约为海面大气压的400倍。\n这是一种量级上的近似。',87,582,515,171,30),
  program('pressure','压力与深度 · 静水压模型',638,146,876,611),
  note('模型深度只改变实验读数，不改变旅程位置。事实与计算：NOAA 压力说明 + 静水压公式。'),
 ]},
 {key:'adaptation',name:'09 · 柔软与耐压',chapter:'02 · 压力与身体',depth:1800,depthLabel:'身体适应',nextLabel:'追踪一场海洋雪　→',objects:[
  ...header('07 / 适应当地条件','结构 + 生化'),title('柔软的身体，\n也能适应高压。',82,158,780,68),
  txt('01',88,374,65,53,27,{color:C.aqua}),body('含水组织不容易被压缩。',165,365,625,64,32,{color:C.white}),rule(452,88,641),
  txt('02',88,482,65,53,27,{color:C.aqua}),body('许多深海动物少有充气空腔。',165,473,625,74,32,{color:C.white}),rule(562,88,641),
  txt('03',88,595,65,53,27,{color:C.aqua}),body('细胞膜与蛋白质也需要\n适应当地压力。',165,587,625,117,32,{color:C.white}),
  program('adaptation','压力与含水组织示意',840,171,657,555),
  note('“少含气空腔”只解释部分机械效应；不表示所有深海动物都无鱼鳔，或能承受任意减压。来源：NOAA / Smithsonian。'),
 ]},
 {key:'snow',name:'10 · 深海的雪',chapter:'03 · 来自上方的食物',depth:2000,depthLabel:'约2000 m · 物质沉降',nextLabel:'食物怎样抵达深处　→',objects:[
  ...header('08 / 来自上方的联系','海洋雪 · MARINE SNOW'),title('深海，\n也会下雪。',82,174,590,86),
  body('残体、排泄物与微生物，\n聚成缓缓下沉的有机颗粒。',87,426,540,133,33),
  shape(89,601,57,3,C.gold),body('阳光没有照下来，\n食物可以下来。',87,633,540,107,34,{color:C.white}),
  program('snow','海洋雪 · 缓慢沉降',658,150,856,603),
  note('来源：NOAA · What is “marine snow”?　颗粒的形态、速度与密度为解释性示意。'),
 ]},
 {key:'consumption',name:'11 · 沿途的食物网',chapter:'03 · 来自上方的食物',depth:3000,depthLabel:'约3000 m · 沿途利用',nextLabel:'停下来，看一段实录　→',objects:[
  ...header('09 / 路途也在改变食物','沉降 · 摄食 · 分解'),title('不是每一粒雪，\n都能到达海底。',82,167,730,69),
  body('颗粒在下沉途中被动物摄食，\n也被微生物分解。',87,379,560,139,33),rule(558,84,530),
  body('抵达深处的供给，还取决于\n上方生产、沿途消耗与水流。\n同样的深度，不是同样的生活。',87,591,560,158,30),
  program('sinking','沉降食物的沿途去向',711,168,802,570),
  note('图中不设全球统一的剩余百分比；真实通量随地点与条件变化。来源：NOAA / WHOI Biological Carbon Pump。'),
 ]},
 {key:'crossota',name:'12 · 3700米的相遇',chapter:'03 · 真实科考档案',depth:3700,depthLabel:'真实档案 · 约3700 m',nextLabel:'回到假想下潜　→',objects:[
  ...header('档案 01 / 一次真实相遇','2016.04.24 · 马里亚纳 · NOAA'),
  program('movie','Crossota · 11秒真实影像',83,154,985,624),
  txt('约',1115,161,65,50,31,{color:C.soft}),num('3700',1108,206,410,98),txt('米',1119,323,300,55,31,{color:C.soft}),
  title('一只水母，\n悬停在深处。',1113,403,405,49),
  body('Crossota 属水母\n长短触手伸向周围水体。',1119,543,396,110,28),
  body('亮丽的颜色来自潜器照明；\n这段影像不证明它正在自发光。',1119,659,396,124,24,{color:'#bdcfd6'}),
 ]},
 {key:'arrival',name:'13 · 抵达4000米',chapter:'04 · 海底的生产者',depth:4000,depthLabel:'假想终点 · 4000 m',nextLabel:'研究真实的黑烟囱　→',objects:[
  program('floor','假想热液环境 · 海底情境',0,157,1600,653),
  ...header('10 / 我们选择的终点','海底情境示意 · 非现场记录'),
  num('4000',75,183,920,214),txt('米',680,309,150,78,55,{color:C.soft}),
  txt('不是海洋的尽头。',88,465,900,99,64,{fontFamily:'Noto Serif SC',lineHeight:1.2}),
  body('在这次假想旅程里，我们选择\n一处热液环境作为终点。',899,321,615,137,34,{color:C.white}),
  rule(503,899,605),body('只有特定地质条件下才形成热液喷口。\n并非下到4000米，就会遇到这一景观。',899,534,611,150,29),
  note('接下来借助不同海域的真实档案，解释热液如何与生命相连。4000米是叙事选择，不是实拍地点的统一深度。'),
 ]},
 {key:'vents',name:'14 · 黑烟从哪里来',chapter:'04 · 真实热液档案',depth:4000,depthLabel:'档案地点 · 约3290 m',nextLabel:'追问食物的真正起点　→',objects:[
  ...header('档案 02 / 黑烟囱','2016 · 马里亚纳 · NOAA'),
  title('黑烟，\n是矿物的析出。',82,154,760,65),
  body('海水进入裂隙，受热并与岩石反应，\n携带化学物质返回海底。',87,332,708,104,29),
  num('339',90,447,300,82,C.gold),txt('°C',332,480,100,51,32,{color:C.gold}),body('测得的喷口流体温度',442,481,360,53,25),
  program('vent','热液与冷海水混合 · 形成示意',85,562,709,198),
  pic('vent',836,150,678,570,'cover'),
  note('实际照片：所在海底约3290米。339°C不是周围海水或动物体温；黑色羽流不是燃烧烟雾。',837,739,680),
 ]},
 {key:'chemosynthesis',name:'15 · 化学能怎样变成食物',chapter:'04 · 海底的生产者',depth:4000,depthLabel:'机制 · 化能合成',nextLabel:'看见一段共生关系　→',objects:[
  ...header('11 / 微生物是桥梁','以硫化物氧化为例'),title('把化学反应，接到食物网。',83,153,1430,70),
  body('一些微生物利用化学反应释放的能量，把无机碳转变成有机物。',86,257,1420,75,34),
  program('chemistry','化能合成 · 能量与碳源分流',87,342,1425,393),
  note('热液本身不是现成食物；能量、反应物与碳源必须经过生产者的代谢。来源：NOAA / WHOI。'),
 ]},
 {key:'symbiosis',name:'16 · 请进身体的生产者',chapter:'04 · 真实共生案例',depth:4000,depthLabel:'档案地点 · 约2560 m',nextLabel:'并看两条食物路线　→',objects:[
  pic('worms',0,0,875,900,'cover'),graphic('sideShade',0,0,1600,900),
  ...photoHeader('档案 03 / 管虫与共生细菌','2011 · Galápagos Rift · NOAA'),
  title('把生产者，\n请进身体里。',920,169,600,65),
  body('巨型管虫 Riftia pachyptila 的成体\n没有口与完整的消化道。',926,369,584,116,29),
  body('体内的共生细菌进行化能合成，\n为它提供营养。',926,496,584,102,30,{color:C.white}),
  program('symbiosis','管虫与细菌 · 双向交换',921,616,594,144),
  {...note('Tempus Fugit 热液区 · 探测区域约2560 m',86,761,785),appearance:{fontFamily,fontSize:20,color:'#e1ede8',lineHeight:1.35,shadows:[{x:0,y:1,blur:6,color:'#020913'}]}},
 ]},
 {key:'energy',name:'17 · 两条路线相遇',chapter:'04 · 理解能量来源',depth:4000,depthLabel:'回望 · 能量与物质',nextLabel:'把观察变成证据　→',objects:[
  ...header('12 / 回答出发时的问题','阳光照不到，生命怎样继续？'),title('黑暗中，两条路线相遇。',83,151,1420,70),
  program('routes','两条初级生产路线的汇合',85,302,1425,393),
  body('化能合成可不由当地阳光直接驱动；本例仍利用海水中的氧，不能据此说整个生态系统与太阳完全无关。',88,716,1415,90,26),
 ]},
 {key:'evidence',name:'18 · 从镜头到证据',chapter:'05 · 观察与解释',depth:4000,depthLabel:'科考档案 · 4755 m',nextLabel:'带着问题返航　→',objects:[
  ...header('13 / 看见，是理解的开始','判断示例 · 非右图现场记录'),title('镜头拍到了什么？',83,144,1430,70),
  btn('“动物停在喷口附近。”',87,285,687,102,'#observation'),
  btn('“它一定是在取暖。”',87,413,687,102,'#interpretation'),
  btn('“营养有多少来自共生细菌？”',87,541,687,102,'#question'),
  body('影像记录形态与动作。\n传感器、样本与重复观察，帮助检验解释。',88,686,680,100,26),
  pic('rov',828,252,686,323,'cover'),
  note('研究工具档案 · Deep Discoverer · 2025 · 4755 m · NOAA',830,589,684),
 ],states:[
  {key:'observation',name:'观察',objects:[shape(86,284,4,104,C.aqua),txt('这是可以记录的观察。',830,652,685,62,32,{color:C.aqua}),body('位置与行为可来自影像；仍应保留时间、地点和拍摄条件。',832,716,680,83,26)]},
  {key:'interpretation',name:'解释',objects:[shape(86,412,4,104,C.gold),txt('“一定”超出了现有证据。',830,652,685,62,32,{color:C.gold}),body('停在附近不等于为了取暖。要区分其他解释，需要环境测量与比较。',832,716,680,83,26)]},
  {key:'question',name:'可研究的问题',objects:[shape(86,540,4,104,C.aqua),txt('这是可继续调查的问题。',830,652,685,62,32,{color:C.aqua}),body('样本、代谢分析与重复观察，可进一步研究营养来源。',832,716,680,83,26)]},
 ],initial:'observation'},
 {key:'return',name:'19 · 带回海面的问题',chapter:'返航',depth:0,depthLabel:'返回海面',nextLabel:'查看资料与出处　→',objects:[
  pic('hero',0,0,1600,900),graphic('returnShade',0,0,1600,900),program('surface','返航光束 · 情境动效',0,0,1600,810),
  ...photoHeader('RETURN / 返航','我们带回的，是一种理解方法'),
  txt('把问题，\n带回海面。',80,224,908,310,105,{fontFamily:'Noto Serif SC',lineHeight:1.28,letterSpacing:1}),
  body('陌生的形态，放回它真正的环境里，\n就开始有了可理解的原因。',88,610,835,117,32,{color:'#d5e4e4'}),
  txt('01',1010,300,67,60,25,{color:C.gold}),body('它在什么条件下生活？',1090,292,422,84,31,{color:C.white}),rule(415,1012,493),
  txt('02',1010,454,67,60,25,{color:C.gold}),body('能量与物质从哪里来？',1090,446,422,84,31,{color:C.white}),rule(572,1012,493),
  txt('03',1010,610,67,60,25,{color:C.gold}),body('证据足够解释到哪一步？',1090,602,422,103,31,{color:C.white}),
  note('这是一条假想下潜路线。真实影像来自各自标注的航次；感谢持续研究海洋的人们。',88,768,1410),
 ]},
 {key:'sources',name:'20 · 资料与素材出处',chapter:'资料',depth:0,depthLabel:'证据与致谢',nextLabel:'返回开场　↺',objects:[
  ...header('SOURCES / 资料与素材','链接需联网 · 演示主体可离线观看'),title('让每一份惊奇，都有出处。',83,145,1410,66),
  program('sources','资料与素材 · 可访问来源',86,253,1423,537),
 ]},
];

export const files={hero:'hero-surface.jpg',vent:'vent-black-smoker-noaa.jpg',worms:'tubeworms-tempus-fugit-noaa.jpg',rov:'rov-deep-discoverer-noaa.jpg'};
export const graphics={
 coverShade:`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><defs><linearGradient id="s"><stop stop-color="#020b17" stop-opacity=".34"/><stop offset=".55" stop-color="#020b17" stop-opacity=".06"/><stop offset="1" stop-color="#020b17" stop-opacity="0"/></linearGradient><linearGradient id="b" x2="0" y2="1"><stop offset=".7" stop-color="#020913" stop-opacity="0"/><stop offset="1" stop-color="#020913" stop-opacity=".65"/></linearGradient></defs><path fill="url(#s)" d="M0 0h1600v900H0z"/><path fill="url(#b)" d="M0 0h1600v900H0z"/></svg>`,
 returnShade:`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><defs><linearGradient id="s"><stop stop-color="#02101c" stop-opacity=".45"/><stop offset=".5" stop-color="#02101c" stop-opacity=".4"/><stop offset="1" stop-color="#02101c" stop-opacity=".89"/></linearGradient></defs><path fill="url(#s)" d="M0 0h1600v900H0z"/></svg>`,
 sideShade:`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><defs><linearGradient id="s"><stop stop-color="#02101c" stop-opacity=".08"/><stop offset=".48" stop-color="#02101c" stop-opacity=".05"/><stop offset=".56" stop-color="#04111d"/><stop offset="1" stop-color="#04111d"/></linearGradient><linearGradient id="t" x2="0" y2="1"><stop stop-color="#020913" stop-opacity=".9"/><stop offset=".15" stop-color="#020913" stop-opacity="0"/><stop offset=".8" stop-color="#020913" stop-opacity="0"/><stop offset="1" stop-color="#020913" stop-opacity=".9"/></linearGradient></defs><path fill="url(#s)" d="M0 0h1600v900H0z"/><path fill="url(#t)" d="M0 0h1600v900H0z"/></svg>`,
};

